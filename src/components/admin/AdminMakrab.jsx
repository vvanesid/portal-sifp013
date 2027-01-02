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
  PORTAL_IDENTITY,
  copyToClipboard,
  createDebouncedFn,
  emitPortalEvent,
  mapSupabaseError,
  normalizeEmail,
  readSecureStorageJson,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  withTransientRetry,
  writeSecureStorageJson,
  writeStorageJson,
} from '../../utils/portalUtils';
import {
  ArrowLeft,
  Calendar,
  CalendarDays,
  Check,
  Copy,
  Edit3,
  ExternalLink,
  Loader2,
  MapPin,
  Plus,
  Search,
  Tent,
  Trash2,
  Users,
  Utensils,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';

const KEGIATAN_CACHE_KEY = 'sifp013_admin_kegiatan_cache_v3';
const LEGACY_KEGIATAN_CACHE_KEY = 'sifp013_admin_kegiatan_cache_v2';
const MAKRAB_INFO_CACHE_KEY = 'makrab_info_cache';
const MAKRAB_STATUS_CACHE_KEY = 'makrab_status_cache';
const STRICT_MODE_JOIN_DELAY_MS = 60;
const DEFAULT_MAKRAB_NOMINAL = 200000;
const DEFAULT_MAKRAB_NOMINAL_DP = 100000;

const KEGIATAN_COLUMNS = 'id, nama, ikon, deskripsi, status';
const MAKRAB_COLUMNS = 'id, nama, status';
const KONSUMSI_COLUMNS = 'id, namamenu, divisi, created_at';
const KOORDINATOR_COLUMNS = 'id, posisi, nama';

const STATUS_KEGIATAN_OPTIONS = [
  { id: 'On Progress', badgeCls: 'badge-royal' },
  { id: 'Coming Soon', badgeCls: 'badge-warning' },
  { id: 'Selesai', badgeCls: 'badge-success' },
  { id: 'Cancelled', badgeCls: 'badge-danger' },
];

const PAYMENT_STATUS_OPTIONS = [
  { id: 'LUNAS', label: 'LUNAS', badgeCls: 'badge-success' },
  { id: 'DP 50%', label: 'DP 50%', badgeCls: 'badge-warning' },
  {
    id: 'BELUM',
    label: 'Belum Bayar',
    badgeCls:
      'bg-[var(--surface-sub)] text-[var(--text-muted)] border border-[var(--border-widget)]',
  },
];

const ICON_PRESETS = ['📌', '🏕️', '🎓', '🤝', '🏆', '🎉', '📢', '🍽️'];

const DEFAULT_MAKRAB_INFO = {
  waktu: 'Sabtu - Minggu (Menyesuaikan)',
  lokasi: 'Kawasan Wisata / Vila',
  status: 'On Progress',
  nominal: DEFAULT_MAKRAB_NOMINAL,
  nominal_dp: DEFAULT_MAKRAB_NOMINAL_DP,
};

const MAX_NAMA_LEN = 140;
const MAX_DESK_LEN = 450;
const MAX_WAKTU_LEN = 160;
const MAX_LOKASI_LEN = 300;
const MAX_POSISI_LEN = 100;
const MAX_DIVISI_LEN = 80;

function sanitizeSingle(val, maxLen = 140) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: false });
}

function sanitizeMulti(val, maxLen = 450) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: true });
}

function sanitizeIcon(rawIcon, fallback = '📌') {
  if (!rawIcon || typeof rawIcon !== 'string') return fallback;
  const trimmed = rawIcon.trim();
  if (!trimmed || /[\uE000-\uF8FF\uFFFD]/.test(trimmed)) return fallback;
  return trimmed.slice(0, 16);
}

function normalizeStatus(status) {
  const raw = sanitizeSingle(status || '', 40);
  if (raw === 'Sedang Aktif' || raw === 'Berlangsung' || raw === 'Buka Pendaftaran') {
    return 'On Progress';
  }
  if (raw === 'Akan Datang' || raw === 'Mendatang') return 'Coming Soon';
  if (raw === 'Dibatalkan') return 'Cancelled';
  return STATUS_KEGIATAN_OPTIONS.some((s) => s.id === raw) ? raw : 'On Progress';
}

function normalizePaymentStatus(status) {
  const upper = sanitizeSingle(status || '', 30).toUpperCase();
  if (upper === 'LUNAS') return 'LUNAS';
  if (upper === 'DP 50%' || upper === 'DP') return 'DP 50%';
  return 'BELUM';
}

function normalizeNominal(rawVal, fallback, maxVal = 10000000) {
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num < 1000 || num > maxVal) return fallback;
  return Math.round(num);
}

function normalizeKegiatanRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.id === null || row.id === undefined) return null;
  return {
    id: String(row.id),
    nama: sanitizeSingle(row.nama || 'Kegiatan Kelas', MAX_NAMA_LEN),
    ikon: sanitizeIcon(row.ikon, '📌'),
    deskripsi: sanitizeMulti(row.deskripsi || '', MAX_DESK_LEN),
    status: normalizeStatus(row.status),
  };
}

function normalizeMakrabRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.id === null || row.id === undefined) return null;
  const nama = sanitizeSingle(row.nama || '', MAX_NAMA_LEN);
  if (!nama) return null;
  return {
    id: String(row.id),
    nama,
    status: normalizePaymentStatus(row.status),
  };
}

// Dokumen 2: Kolom konsumsi_makrab tersimpan di PostgreSQL dalam huruf kecil 'namamenu'
function normalizeKonsumsiRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.id === null || row.id === undefined) return null;
  const namamenu = sanitizeSingle(
    row.namamenu || row.namaMenu || row.nama_menu || '',
    MAX_NAMA_LEN
  );
  if (!namamenu) return null;
  return {
    id: String(row.id),
    namamenu,
    divisi: sanitizeSingle(row.divisi || 'Panitia Konsumsi', MAX_DIVISI_LEN),
    created_at: row.created_at || null,
  };
}

function normalizeKoordinatorRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.id === null || row.id === undefined) return null;
  const nama = sanitizeSingle(row.nama || '', MAX_NAMA_LEN);
  if (!nama) return null;
  return {
    id: String(row.id),
    posisi: sanitizeSingle(row.posisi || 'Koordinator', MAX_POSISI_LEN),
    nama,
  };
}

function normalizeMakrabInfo(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_MAKRAB_INFO;
  const nominal = normalizeNominal(
    raw.nominal ?? raw.nominal_lunas,
    DEFAULT_MAKRAB_NOMINAL
  );
  const nominal_dp = normalizeNominal(
    raw.nominal_dp ?? raw.nominalDp,
    Math.round(nominal / 2),
    nominal
  );
  return {
    waktu: sanitizeSingle(raw.waktu || DEFAULT_MAKRAB_INFO.waktu, MAX_WAKTU_LEN),
    lokasi: sanitizeSingle(raw.lokasi || DEFAULT_MAKRAB_INFO.lokasi, MAX_LOKASI_LEN),
    status: normalizeStatus(raw.status || DEFAULT_MAKRAB_INFO.status),
    nominal,
    nominal_dp,
  };
}

// UU PDP: Enkripsi cache lokal (memuat nama peserta & status pembayaran)
function readAdminKegiatanCache() {
  removeStorageKey(LEGACY_KEGIATAN_CACHE_KEY);
  const parsed = readSecureStorageJson(KEGIATAN_CACHE_KEY, null);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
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
      mahasiswaList: Array.isArray(parsed.mahasiswaList) ? parsed.mahasiswaList : [],
    };
  }
  return null;
}

function writeAdminKegiatanCache(payload) {
  writeSecureStorageJson(KEGIATAN_CACHE_KEY, payload);
}

async function verifyPanitiaOrAdminAccess({
  isAdminProp,
  targetKegiatanId = null,
  requireSuperAdmin = false,
  requireMakrabScope = false,
}) {
  if (!isSupabaseConfigured) return false;

  const adminCheck = await verifyAuthorizedAdmin(supabase);
  if (adminCheck.authorized && adminCheck.isSuperAdmin) return true;
  if (requireSuperAdmin || isAdminProp) return false;

  try {
    const { data, error } = await supabase.auth.getUser();
    const userEmail = normalizeEmail(data?.user?.email || '');
    if (error || !userEmail) return false;

    const { data: roleRows, error: roleErr } = await supabase
      .from('user_roles')
      .select('id, kegiatan_id, kegiatan ( nama )')
      .ilike('user_email', userEmail)
      .eq('role', 'panitia');

    if (roleErr || !Array.isArray(roleRows) || roleRows.length === 0) return false;

    const hasGlobalPanitia = roleRows.some((r) => !r.kegiatan_id);
    if (hasGlobalPanitia) return true;

    if (requireMakrabScope) {
      return roleRows.some((r) =>
        String(r.kegiatan?.nama || '')
          .toLowerCase()
          .includes('makrab')
      );
    }

    if (targetKegiatanId) {
      return roleRows.some((r) => String(r.kegiatan_id) === String(targetKegiatanId));
    }

    return true;
  } catch {
    return false;
  }
}

export default function AdminMakrab({
  isAdmin = false,
  userRoles = [],
  onBack,
  showAlert,
  showConfirm,
}) {
  const portalCtx = usePortalData();
  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);

  const [initialCache] = useState(() => readAdminKegiatanCache());

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const panitiaRules = useMemo(
    () => (Array.isArray(userRoles) ? userRoles.filter((r) => r.role === 'panitia') : []),
    [userRoles]
  );

  const hasAllKegiatanScope = useMemo(
    () => Boolean(isAdmin) || panitiaRules.some((r) => !r.kegiatan_id),
    [isAdmin, panitiaRules]
  );

  const allowedKegiatanIds = useMemo(
    () => new Set(panitiaRules.map((r) => String(r.kegiatan_id)).filter(Boolean)),
    [panitiaRules]
  );

  const canManageMakrab = useMemo(
    () =>
      hasAllKegiatanScope ||
      panitiaRules.some((r) =>
        String(r.kegiatan_nama || '')
          .toLowerCase()
          .includes('makrab')
      ),
    [hasAllKegiatanScope, panitiaRules]
  );

  const canManageKegiatan = useCallback(
    (kegiatanId) => {
      if (hasAllKegiatanScope) return true;
      return allowedKegiatanIds.has(String(kegiatanId));
    },
    [hasAllKegiatanScope, allowedKegiatanIds]
  );

  const [activeTab, setActiveTab] = useState('kegiatan');
  const [makrabSubTab, setMakrabSubTab] = useState('peserta');
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);

  // Data Entities (100% sesuai Dokumen 2)
  const [kegiatanList, setKegiatanList] = useState(() => initialCache?.kegiatanList || []);
  const [makrabList, setMakrabList] = useState(() => initialCache?.makrabList || []);
  const [konsumsiList, setKonsumsiList] = useState(() => initialCache?.konsumsiList || []);
  const [koordinatorList, setKoordinatorList] = useState(
    () => initialCache?.koordinatorList || []
  );
  const [makrabInfo, setMakrabInfo] = useState(
    () => initialCache?.makrabInfo || DEFAULT_MAKRAB_INFO
  );
  const [mahasiswaList, setMahasiswaList] = useState(() => initialCache?.mahasiswaList || []);

  // Filter & Pencarian Kegiatan
  const [filterStatusKeg, setFilterStatusKeg] = useState('all');
  const [searchKeg, setSearchKeg] = useState('');
  const deferredSearchKeg = useDeferredValue(searchKeg);

  // Form Tambah Kegiatan (Khusus Super Admin — selaras RLS INSERT public.kegiatan)
  const [kegNama, setKegNama] = useState('');
  const [kegIkon, setKegIkon] = useState('📌');
  const [kegStatus, setKegStatus] = useState('On Progress');
  const [kegDeskripsi, setKegDeskripsi] = useState('');
  const [editingKegId, setEditingKegId] = useState(null);
  const [editKegDraft, setEditKegDraft] = useState(null);

  // Form Makrab — Peserta
  const [pesertaNama, setPesertaNama] = useState('');
  const [pesertaStatus, setPesertaStatus] = useState('DP 50%');
  const [pesertaSearch, setPesertaSearch] = useState('');
  const deferredPesertaSearch = useDeferredValue(pesertaSearch);
  const [pesertaFilter, setPesertaFilter] = useState('ALL');

  // Form Makrab — Konsumsi
  const [menuNama, setMenuNama] = useState('');
  const [menuDivisi, setMenuDivisi] = useState('Panitia Konsumsi');

  // Form Makrab — Koordinator
  const [koorPosisi, setKoorPosisi] = useState('');
  const [koorNama, setKoorNama] = useState('');

  // Form Makrab — Info, Status & Nominal Dinamis
  const [infoWaktu, setInfoWaktu] = useState(
    () => initialCache?.makrabInfo?.waktu || DEFAULT_MAKRAB_INFO.waktu
  );
  const [infoLokasi, setInfoLokasi] = useState(
    () => initialCache?.makrabInfo?.lokasi || DEFAULT_MAKRAB_INFO.lokasi
  );
  const [infoStatus, setInfoStatus] = useState(
    () => initialCache?.makrabInfo?.status || DEFAULT_MAKRAB_INFO.status
  );
  const [infoNominal, setInfoNominal] = useState(
    () => String(initialCache?.makrabInfo?.nominal || DEFAULT_MAKRAB_NOMINAL)
  );
  const [infoNominalDp, setInfoNominalDp] = useState(
    () => String(initialCache?.makrabInfo?.nominal_dp || DEFAULT_MAKRAB_NOMINAL_DP)
  );
  const [infoDirty, setInfoDirty] = useState(false);

  // Busy & Copy States
  const [saving, setSaving] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [copiedRekap, setCopiedRekap] = useState(false);

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const savingRef = useRef(false);
  const savingEditRef = useRef(false);
  const copyTimerRef = useRef(null);
  const infoDirtyRef = useRef(false);
  infoDirtyRef.current = infoDirty;

  const hasUnsavedChanges = Boolean(
    kegNama.trim() ||
      kegDeskripsi.trim() ||
      pesertaNama.trim() ||
      menuNama.trim() ||
      koorPosisi.trim() ||
      koorNama.trim() ||
      editingKegId ||
      infoDirty
  );

  const handleSafeBack = useCallback(() => {
    if (hasUnsavedChanges && typeof showConfirm === 'function') {
      showConfirm(
        'Ada perubahan kegiatan atau Makrab yang belum disimpan. Keluar dan buang perubahan?',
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

  const broadcastKegiatanSync = useCallback((updatedMakrabInfo = null) => {
    if (updatedMakrabInfo) {
      writeStorageJson(MAKRAB_INFO_CACHE_KEY, updatedMakrabInfo);
      try {
        localStorage.setItem(MAKRAB_STATUS_CACHE_KEY, updatedMakrabInfo.status);
      } catch {
        // Abaikan jika localStorage penuh
      }
    }
    emitPortalEvent(PORTAL_EVENTS.KEGIATAN_UPDATED);
  }, []);

  const fetchAll = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const [kegRes, makrabRes, konRes, koorRes, infoRes, mhsRes] = await Promise.all([
        withTransientRetry(() =>
          supabase.from('kegiatan').select(KEGIATAN_COLUMNS).order('nama', { ascending: true })
        ),
        withTransientRetry(() =>
          supabase.from('makrab').select(MAKRAB_COLUMNS).order('nama', { ascending: true })
        ),
        withTransientRetry(() =>
          supabase
            .from('konsumsi_makrab')
            .select(KONSUMSI_COLUMNS)
            .order('created_at', { ascending: true })
        ),
        withTransientRetry(() =>
          supabase
            .from('koordinator_makrab')
            .select(KOORDINATOR_COLUMNS)
            .order('posisi', { ascending: true })
        ),
        withTransientRetry(() =>
          supabase.from('pengaturan').select('data').eq('id', 'makrab_info').maybeSingle()
        ),
        withTransientRetry(() =>
          supabase.from('mahasiswa').select('id, nim, nama').order('nama', { ascending: true })
        ),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const nextKeg =
        !kegRes.error && Array.isArray(kegRes.data)
          ? kegRes.data.map(normalizeKegiatanRow).filter(Boolean)
          : null;
      const nextMakrab =
        !makrabRes.error && Array.isArray(makrabRes.data)
          ? makrabRes.data.map(normalizeMakrabRow).filter(Boolean)
          : null;
      const nextKon =
        !konRes.error && Array.isArray(konRes.data)
          ? konRes.data.map(normalizeKonsumsiRow).filter(Boolean)
          : null;
      const nextKoor =
        !koorRes.error && Array.isArray(koorRes.data)
          ? koorRes.data.map(normalizeKoordinatorRow).filter(Boolean)
          : null;
      const nextInfo = !infoRes.error ? normalizeMakrabInfo(infoRes.data?.data) : null;
      const nextMhs =
        !mhsRes.error && Array.isArray(mhsRes.data)
          ? mhsRes.data.filter(
              (m) => !String(m?.nim || '').trim().toUpperCase().startsWith('EXT-')
            )
          : null;

      if (nextKeg) setKegiatanList(nextKeg);
      if (nextMakrab) setMakrabList(nextMakrab);
      if (nextKon) setKonsumsiList(nextKon);
      if (nextKoor) setKoordinatorList(nextKoor);
      if (nextInfo) {
        setMakrabInfo(nextInfo);
        if (!infoDirtyRef.current) {
          setInfoWaktu(nextInfo.waktu);
          setInfoLokasi(nextInfo.lokasi);
          setInfoStatus(nextInfo.status);
          setInfoNominal(String(nextInfo.nominal));
          setInfoNominalDp(String(nextInfo.nominal_dp));
        }
      }
      if (nextMhs) setMahasiswaList(nextMhs);

      if (nextKeg && nextMakrab && nextKon && nextKoor && nextInfo) {
        writeAdminKegiatanCache({
          kegiatanList: nextKeg,
          makrabList: nextMakrab,
          konsumsiList: nextKon,
          koordinatorList: nextKoor,
          makrabInfo: nextInfo,
          mahasiswaList: nextMhs || [],
        });
      }
    } catch {
      // Pertahankan cache lokal saat gangguan koneksi
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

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
            .channel(`admin-makrab-sync-${uid}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'kegiatan' },
              debouncedFetch
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'makrab' },
              debouncedFetch
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'konsumsi_makrab' },
              debouncedFetch
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'koordinator_makrab' },
              debouncedFetch
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'pengaturan', filter: 'id=eq.makrab_info' },
              debouncedFetch
            )
            .subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    const handleStorage = (e) => {
      if (e.key === KEGIATAN_CACHE_KEY && isMountedRef.current) {
        const synced = readAdminKegiatanCache();
        if (synced) {
          setKegiatanList(synced.kegiatanList);
          setMakrabList(synced.makrabList);
          setKonsumsiList(synced.konsumsiList);
          setKoordinatorList(synced.koordinatorList);
          setMakrabInfo(synced.makrabInfo);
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
  }, [fetchAll]);

  // ==================== CRUD KEGIATAN (public.kegiatan) ====================
  // Sesuai RLS Dokumen 2: INSERT & DELETE khusus Super Admin (is_admin()); UPDATE mendukung Panitia
  const handleTambahKegiatan = async (e) => {
    e.preventDefault();
    if (!isAdmin || savingRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan kegiatan saat koneksi aktif.', 'warning');
      return;
    }

    const cleanNama = sanitizeSingle(kegNama, MAX_NAMA_LEN);
    if (!cleanNama) {
      showAlert?.('Nama kegiatan wajib diisi.', 'error');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({
        isAdminProp: isAdmin,
        requireSuperAdmin: true,
      });
      if (!allowed) {
        showAlert?.('Akses ditolak. Khusus Admin Utama.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('kegiatan')
        .insert([
          {
            nama: cleanNama,
            ikon: sanitizeIcon(kegIkon, '📌'),
            deskripsi: sanitizeMulti(kegDeskripsi, MAX_DESK_LEN),
            status: normalizeStatus(kegStatus),
          },
        ])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || { code: '42501' };
      }

      if (isMountedRef.current) {
        setKegNama('');
        setKegIkon('📌');
        setKegStatus('On Progress');
        setKegDeskripsi('');
      }
      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.('Kegiatan ditambahkan.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menyimpan kegiatan.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleQuickStatusKegiatan = async (item, nextStatus) => {
    if (!canManageKegiatan(item.id) || item.status === nextStatus || busyId === item.id) return;
    if (!isSupabaseConfigured || !isOnline) {
      if (!isOnline) showAlert?.('Offline. Ubah status saat koneksi aktif.', 'warning');
      return;
    }

    setBusyId(item.id);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({
        isAdminProp: isAdmin,
        targetKegiatanId: item.id,
      });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const safeStatus = normalizeStatus(nextStatus);
      const { data: updatedRows, error } = await supabase
        .from('kegiatan')
        .update({ status: safeStatus })
        .eq('id', item.id)
        .select('id');

      if (error || !updatedRows || updatedRows.length === 0) {
        throw error || { code: '42501' };
      }

      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.(`Status "${item.nama}": ${safeStatus}.`, 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal mengubah status kegiatan.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyId('');
    }
  };

  const handleSimpanEditKegiatan = async (id) => {
    if (!canManageKegiatan(id) || savingEditRef.current || !editKegDraft || !isSupabaseConfigured) {
      return;
    }
    if (!isOnline) {
      showAlert?.('Offline. Simpan perubahan saat koneksi aktif.', 'warning');
      return;
    }
    const cleanNama = sanitizeSingle(editKegDraft.nama, MAX_NAMA_LEN);
    if (!cleanNama) {
      showAlert?.('Nama kegiatan wajib diisi.', 'error');
      return;
    }

    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({
        isAdminProp: isAdmin,
        targetKegiatanId: id,
      });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: updatedRows, error } = await supabase
        .from('kegiatan')
        .update({
          nama: cleanNama,
          ikon: sanitizeIcon(editKegDraft.ikon, '📌'),
          deskripsi: sanitizeMulti(editKegDraft.deskripsi, MAX_DESK_LEN),
          status: normalizeStatus(editKegDraft.status),
        })
        .eq('id', id)
        .select('id');

      if (error || !updatedRows || updatedRows.length === 0) {
        throw error || { code: '42501' };
      }

      if (isMountedRef.current) {
        setEditingKegId(null);
        setEditKegDraft(null);
      }
      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.('Kegiatan diperbarui.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal memperbarui kegiatan.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusKegiatan = (item) => {
    if (!isAdmin || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus kegiatan saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Hapus kegiatan "${item.nama}"?`,
      async () => {
        try {
          const allowed = await verifyPanitiaOrAdminAccess({
            isAdminProp: isAdmin,
            requireSuperAdmin: true,
          });
          if (!allowed) {
            showAlert?.('Akses ditolak. Khusus Admin Utama.', 'error');
            return;
          }

          const { data: deletedRows, error } = await supabase
            .from('kegiatan')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || { code: '42501' };
          }

          await fetchAll();
          broadcastKegiatanSync();
          showAlert?.('Kegiatan dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus kegiatan.'), 'error');
        }
      },
      {
        title: 'Hapus Kegiatan?',
        variant: 'danger',
        targetLabel: item.nama,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  // ==================== CRUD MAKRAB: PESERTA (public.makrab) ====================
  const handleTambahPesertaMakrab = async (e) => {
    e.preventDefault();
    if (!canManageMakrab || savingRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Tambah peserta saat koneksi aktif.', 'warning');
      return;
    }

    const cleanNama = sanitizeSingle(pesertaNama, MAX_NAMA_LEN);
    if (!cleanNama) {
      showAlert?.('Nama peserta wajib diisi.', 'error');
      return;
    }
    if (makrabList.some((p) => p.nama.toLowerCase() === cleanNama.toLowerCase())) {
      showAlert?.('Peserta sudah terdaftar.', 'warning');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({
        isAdminProp: isAdmin,
        requireMakrabScope: true,
      });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('makrab')
        .insert([
          {
            nama: cleanNama,
            status: normalizePaymentStatus(pesertaStatus),
          },
        ])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || { code: '42501' };
      }

      if (isMountedRef.current) setPesertaNama('');
      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.('Peserta ditambahkan.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menambah peserta.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleUbahStatusPeserta = async (item, nextStatus) => {
    if (!canManageMakrab || busyId === item.id || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Ubah status saat koneksi aktif.', 'warning');
      return;
    }
    const safeStatus = normalizePaymentStatus(nextStatus);
    if (item.status === safeStatus) return;

    setBusyId(item.id);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({
        isAdminProp: isAdmin,
        requireMakrabScope: true,
      });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: updatedRows, error } = await supabase
        .from('makrab')
        .update({ status: safeStatus })
        .eq('id', item.id)
        .select('id');

      if (error || !updatedRows || updatedRows.length === 0) {
        throw error || { code: '42501' };
      }

      await fetchAll();
      broadcastKegiatanSync();
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal mengubah status bayar.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyId('');
    }
  };

  const handleHapusPeserta = (item) => {
    if (!canManageMakrab || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus peserta saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Keluarkan ${item.nama} dari daftar peserta Makrab?`,
      async () => {
        try {
          const allowed = await verifyPanitiaOrAdminAccess({
            isAdminProp: isAdmin,
            requireMakrabScope: true,
          });
          if (!allowed) {
            showAlert?.('Akses ditolak.', 'error');
            return;
          }

          const { data: deletedRows, error } = await supabase
            .from('makrab')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || { code: '42501' };
          }

          await fetchAll();
          broadcastKegiatanSync();
          showAlert?.('Peserta dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus peserta.'), 'error');
        }
      },
      {
        title: 'Hapus Peserta?',
        variant: 'danger',
        targetLabel: item.nama,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  // ==================== CRUD MAKRAB: KONSUMSI (public.konsumsi_makrab) ====================
  const handleTambahKonsumsi = async (e) => {
    e.preventDefault();
    if (!canManageMakrab || savingRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Tambah konsumsi saat koneksi aktif.', 'warning');
      return;
    }

    const cleanMenu = sanitizeSingle(menuNama, MAX_NAMA_LEN);
    const cleanDivisi = sanitizeSingle(menuDivisi, MAX_DIVISI_LEN) || 'Panitia Konsumsi';
    if (!cleanMenu) {
      showAlert?.('Nama menu wajib diisi.', 'error');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({
        isAdminProp: isAdmin,
        requireMakrabScope: true,
      });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('konsumsi_makrab')
        .insert([{ namamenu: cleanMenu, divisi: cleanDivisi }])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || { code: '42501' };
      }

      if (isMountedRef.current) setMenuNama('');
      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.('Menu konsumsi ditambahkan.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menambah konsumsi.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleHapusKonsumsi = (item) => {
    if (!canManageMakrab || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus konsumsi saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Hapus menu "${item.namamenu}"?`,
      async () => {
        try {
          const allowed = await verifyPanitiaOrAdminAccess({
            isAdminProp: isAdmin,
            requireMakrabScope: true,
          });
          if (!allowed) {
            showAlert?.('Akses ditolak.', 'error');
            return;
          }

          const { data: deletedRows, error } = await supabase
            .from('konsumsi_makrab')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || { code: '42501' };
          }

          await fetchAll();
          broadcastKegiatanSync();
          showAlert?.('Menu dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus menu.'), 'error');
        }
      },
      {
        title: 'Hapus Konsumsi?',
        variant: 'danger',
        targetLabel: item.namamenu,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  // ==================== CRUD MAKRAB: KOORDINATOR (public.koordinator_makrab) ====================
  const handleTambahKoordinator = async (e) => {
    e.preventDefault();
    if (!canManageMakrab || savingRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Tambah koordinator saat koneksi aktif.', 'warning');
      return;
    }

    const cleanPosisi = sanitizeSingle(koorPosisi, MAX_POSISI_LEN);
    const cleanNama = sanitizeSingle(koorNama, MAX_NAMA_LEN);
    if (!cleanPosisi || !cleanNama) {
      showAlert?.('Posisi dan nama koordinator wajib diisi.', 'error');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({
        isAdminProp: isAdmin,
        requireMakrabScope: true,
      });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('koordinator_makrab')
        .insert([{ posisi: cleanPosisi, nama: cleanNama }])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || { code: '42501' };
      }

      if (isMountedRef.current) {
        setKoorPosisi('');
        setKoorNama('');
      }
      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.('Koordinator ditambahkan.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menambah koordinator.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleHapusKoordinator = (item) => {
    if (!canManageMakrab || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Hapus koordinator saat koneksi aktif.', 'warning');
      return;
    }
    showConfirm?.(
      `Hapus ${item.nama} (${item.posisi}) dari daftar panitia?`,
      async () => {
        try {
          const allowed = await verifyPanitiaOrAdminAccess({
            isAdminProp: isAdmin,
            requireMakrabScope: true,
          });
          if (!allowed) {
            showAlert?.('Akses ditolak.', 'error');
            return;
          }

          const { data: deletedRows, error } = await supabase
            .from('koordinator_makrab')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || { code: '42501' };
          }

          await fetchAll();
          broadcastKegiatanSync();
          showAlert?.('Koordinator dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus koordinator.'), 'error');
        }
      },
      {
        title: 'Hapus Koordinator?',
        variant: 'danger',
        targetLabel: `${item.posisi} — ${item.nama}`,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  // ==================== UPDATE INFO MAKRAB (pengaturan.makrab_info) ====================
  const handleSimpanMakrabInfo = async (e) => {
    e.preventDefault();
    if (!canManageMakrab || savingRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Simpan info Makrab saat koneksi aktif.', 'warning');
      return;
    }

    const cleanWaktu = sanitizeSingle(infoWaktu, MAX_WAKTU_LEN) || DEFAULT_MAKRAB_INFO.waktu;
    const cleanLokasi = sanitizeSingle(infoLokasi, MAX_LOKASI_LEN) || DEFAULT_MAKRAB_INFO.lokasi;
    const safeStatus = normalizeStatus(infoStatus);
    const safeNominal = normalizeNominal(infoNominal, makrabInfo.nominal || DEFAULT_MAKRAB_NOMINAL);
    const safeNominalDp = normalizeNominal(
      infoNominalDp,
      Math.round(safeNominal / 2),
      safeNominal
    );

    const payload = {
      waktu: cleanWaktu,
      lokasi: cleanLokasi,
      status: safeStatus,
      nominal: safeNominal,
      nominal_dp: safeNominalDp,
    };

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({
        isAdminProp: isAdmin,
        requireMakrabScope: true,
      });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { error } = await supabase
        .from('pengaturan')
        .upsert({ id: 'makrab_info', data: payload }, { onConflict: 'id' });

      if (error) throw error;

      if (isMountedRef.current) {
        setMakrabInfo(payload);
        setInfoDirty(false);
        infoDirtyRef.current = false;
      }
      await fetchAll();
      broadcastKegiatanSync(payload);
      showAlert?.('Info Makrab disimpan.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menyimpan info Makrab.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  // ==================== FILTER & REKAP ====================
  const scopedKegiatanList = useMemo(() => {
    if (hasAllKegiatanScope) return kegiatanList;
    return kegiatanList.filter((k) => allowedKegiatanIds.has(String(k.id)));
  }, [kegiatanList, hasAllKegiatanScope, allowedKegiatanIds]);

  const kegiatanCounts = useMemo(() => {
    let active = 0;
    let done = 0;
    scopedKegiatanList.forEach((k) => {
      if (k.status === 'Selesai' || k.status === 'Cancelled') done += 1;
      else active += 1;
    });
    return { all: scopedKegiatanList.length, active, done };
  }, [scopedKegiatanList]);

  const visibleKegiatanList = useMemo(() => {
    const q = deferredSearchKeg.trim().toLowerCase();
    return scopedKegiatanList.filter((k) => {
      const isClosed = k.status === 'Selesai' || k.status === 'Cancelled';
      if (filterStatusKeg === 'active' && isClosed) return false;
      if (filterStatusKeg === 'done' && !isClosed) return false;
      if (!q) return true;
      return (
        k.nama.toLowerCase().includes(q) ||
        k.deskripsi.toLowerCase().includes(q) ||
        k.status.toLowerCase().includes(q)
      );
    });
  }, [scopedKegiatanList, filterStatusKeg, deferredSearchKeg]);

  const activeNominalLunas = makrabInfo.nominal || DEFAULT_MAKRAB_NOMINAL;
  const activeNominalDp = makrabInfo.nominal_dp || DEFAULT_MAKRAB_NOMINAL_DP;

  const makrabStats = useMemo(() => {
    let lunas = 0;
    let dp = 0;
    let belum = 0;
    let dana = 0;

    makrabList.forEach((p) => {
      if (p.status === 'LUNAS') {
        lunas += 1;
        dana += activeNominalLunas;
      } else if (p.status === 'DP 50%') {
        dp += 1;
        dana += activeNominalDp;
      } else {
        belum += 1;
      }
    });

    const total = makrabList.length;
    const pct = total > 0 ? Math.round(((lunas + dp) / total) * 100) : 0;
    return { total, lunas, dp, belum, dana, pct };
  }, [makrabList, activeNominalLunas, activeNominalDp]);

  const filteredMakrabList = useMemo(() => {
    const q = deferredPesertaSearch.trim().toLowerCase();
    return makrabList.filter((p) => {
      if (pesertaFilter !== 'ALL' && p.status !== pesertaFilter) return false;
      if (!q) return true;
      return p.nama.toLowerCase().includes(q);
    });
  }, [makrabList, pesertaFilter, deferredPesertaSearch]);

  const handleCopyRekapMakrab = useCallback(async () => {
    if (filteredMakrabList.length === 0) return;

    const lines = [
      `*REKAP PEMBAYARAN MAKRAB ${kodeKelas}*`,
      `Dana Terkumpul: *Rp ${makrabStats.dana.toLocaleString('id-ID')}*`,
      `Lunas: ${makrabStats.lunas} | DP 50%: ${makrabStats.dp} | Belum: ${makrabStats.belum}`,
      '',
      ...filteredMakrabList.map((p, idx) => {
        const lbl =
          p.status === 'LUNAS' || p.status === 'DP 50%' ? p.status : 'Belum Bayar';
        return `${idx + 1}. ${p.nama} — [${lbl}]`;
      }),
    ];

    const ok = await copyToClipboard(lines.join('\n'));
    if (!ok) {
      showAlert?.('Gagal menyalin rekap.', 'error');
      return;
    }

    setCopiedRekap(true);
    showAlert?.('Rekap pembayaran disalin.', 'sukses');
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopiedRekap(false);
    }, 2200);
  }, [filteredMakrabList, kodeKelas, makrabStats, showAlert]);

  const safeInfoLokasiUrl = sanitizeHttpUrl(infoLokasi, { httpsOnly: true });

  const inputCls =
    'w-full px-3.5 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';
  const editInputCls =
    'w-full px-3 py-1.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-lg text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150';

  const makrabStatusBadgeCls =
    STATUS_KEGIATAN_OPTIONS.find((s) => s.id === makrabInfo.status)?.badgeCls || 'badge-royal';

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
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'kegiatan'}
              onClick={() => handleSwitchTab('kegiatan')}
              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                activeTab === 'kegiatan'
                  ? 'bg-[var(--accent-royal)] text-white'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" />
              <span>Kegiatan</span>
            </button>

            {canManageMakrab && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'makrab'}
                onClick={() => handleSwitchTab('makrab')}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                  activeTab === 'makrab'
                    ? 'bg-[var(--accent-royal)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Tent className="w-3.5 h-3.5" />
                <span>Makrab</span>
              </button>
            )}
          </div>
        </div>

        <span
          className={`text-xs font-extrabold px-3 py-1 rounded-full w-fit ${makrabStatusBadgeCls}`}
        >
          Makrab: {makrabInfo.status}
        </span>
      </div>

      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="badge-warning px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>Offline. Perubahan kegiatan &amp; Makrab menunggu koneksi aktif.</span>
        </div>
      )}

      {/* ==================== TAB 1: AGENDA KEGIATAN KELAS ==================== */}
      {activeTab === 'kegiatan' && (
        <div className="space-y-5">
          {isAdmin && (
            <form
              onSubmit={handleTambahKegiatan}
              className="surface-sub p-5 rounded-2xl space-y-3.5"
            >
              <h3 className="font-extrabold text-[var(--text-primary)] text-sm">
                Kegiatan Baru
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Nama Kegiatan *
                  </label>
                  <input
                    type="text"
                    maxLength={MAX_NAMA_LEN}
                    value={kegNama}
                    onChange={(e) => setKegNama(e.target.value)}
                    placeholder="Bukber / Baksos / Rapat Kelas"
                    className={inputCls}
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Ikon
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      maxLength={8}
                      value={kegIkon}
                      onChange={(e) => setKegIkon(e.target.value)}
                      className="w-16 px-2.5 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-center text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)]"
                    />
                    <div className="flex flex-wrap gap-1">
                      {ICON_PRESETS.slice(0, 4).map((ic) => (
                        <button
                          key={ic}
                          type="button"
                          onClick={() => setKegIkon(ic)}
                          className={`w-8 h-8 rounded-lg border text-sm flex items-center justify-center transition-colors duration-150 cursor-pointer ${
                            kegIkon === ic
                              ? 'bg-[var(--accent-royal-soft)] border-[var(--accent-royal-border)]'
                              : 'bg-[var(--surface-1)] border-[var(--border-widget)] hover:border-[var(--accent-royal-border)]'
                          }`}
                        >
                          {ic}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Status
                  </label>
                  <select
                    value={kegStatus}
                    onChange={(e) => setKegStatus(e.target.value)}
                    className={`${inputCls} font-bold`}
                  >
                    {STATUS_KEGIATAN_OPTIONS.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.id}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2 lg:col-span-4">
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Deskripsi Singkat
                  </label>
                  <input
                    type="text"
                    maxLength={MAX_DESK_LEN}
                    value={kegDeskripsi}
                    onChange={(e) => setKegDeskripsi(e.target.value)}
                    placeholder="Info singkat, jadwal, atau catatan acara..."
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

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                <CalendarDays className="w-5 h-5" />
              </div>
              <h3 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] tabular-nums">
                Kegiatan ({visibleKegiatanList.length})
              </h3>
            </div>

            {scopedKegiatanList.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="segmented-control" role="group" aria-label="Filter status kegiatan">
                  {[
                    { id: 'all', label: 'Semua', count: kegiatanCounts.all },
                    { id: 'active', label: 'Aktif', count: kegiatanCounts.active },
                    { id: 'done', label: 'Selesai', count: kegiatanCounts.done },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={filterStatusKeg === tab.id}
                      onClick={() => setFilterStatusKeg(tab.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer tabular-nums ${
                        filterStatusKeg === tab.id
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
                    value={searchKeg}
                    aria-label="Cari kegiatan"
                    onChange={(e) => setSearchKeg(e.target.value)}
                    placeholder="Cari kegiatan..."
                    className="w-full pl-8 pr-8 py-2 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                  />
                  {searchKeg && (
                    <button
                      type="button"
                      onClick={() => setSearchKeg('')}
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
            {visibleKegiatanList.length} kegiatan ditampilkan
          </span>

          {loading ? (
            <div className="space-y-3" aria-hidden="true">
              {[1, 2].map((n) => (
                <div key={n} className="h-24 rounded-2xl skeleton-shimmer" />
              ))}
            </div>
          ) : visibleKegiatanList.length === 0 ? (
            <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
              {scopedKegiatanList.length === 0 ? 'Belum ada kegiatan.' : 'Kegiatan tidak ditemukan.'}
            </div>
          ) : (
            <div className="space-y-3">
              {visibleKegiatanList.map((item) => {
                const isEditing = editingKegId === item.id && editKegDraft;
                const statusMeta =
                  STATUS_KEGIATAN_OPTIONS.find((s) => s.id === item.status) ||
                  STATUS_KEGIATAN_OPTIONS[0];

                return (
                  <div
                    key={item.id}
                    className="surface-widget p-4 rounded-2xl hover:border-[var(--accent-royal-border)] transition-colors duration-150"
                  >
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <span className="text-2xl shrink-0">{item.ikon}</span>
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h4
                                className={`font-extrabold text-sm sm:text-base ${
                                  item.status === 'Cancelled'
                                    ? 'line-through text-[var(--text-muted)]'
                                    : 'text-[var(--text-primary)]'
                                }`}
                              >
                                {item.nama}
                              </h4>
                              <select
                                aria-label={`Ubah status ${item.nama}`}
                                disabled={busyId === item.id || !isOnline}
                                value={item.status}
                                onChange={(e) => handleQuickStatusKegiatan(item, e.target.value)}
                                className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full cursor-pointer focus:outline-none disabled:opacity-60 ${statusMeta.badgeCls}`}
                              >
                                {STATUS_KEGIATAN_OPTIONS.map((st) => (
                                  <option key={st.id} value={st.id}>
                                    {st.id}
                                  </option>
                                ))}
                              </select>
                            </div>
                            {item.deskripsi && (
                              <p className="text-xs text-[var(--text-secondary)] leading-relaxed whitespace-pre-line">
                                {item.deskripsi}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 self-start sm:self-center shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingKegId(item.id);
                              setEditKegDraft({
                                nama: item.nama,
                                ikon: item.ikon,
                                status: item.status,
                                deskripsi: item.deskripsi,
                              });
                            }}
                            title="Edit kegiatan"
                            aria-label={`Edit ${item.nama}`}
                            className="badge-warning active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>

                          {isAdmin && (
                            <button
                              type="button"
                              disabled={!isOnline}
                              onClick={() => handleHapusKegiatan(item)}
                              title="Hapus kegiatan"
                              aria-label={`Hapus ${item.nama}`}
                              className="badge-danger active:scale-95 w-9 h-9 rounded-xl flex items-center justify-center transition-transform duration-150 cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="surface-sub space-y-3 p-3.5 rounded-xl">
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Nama Kegiatan
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_NAMA_LEN}
                              value={editKegDraft.nama}
                              onChange={(e) =>
                                setEditKegDraft((p) => ({ ...p, nama: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Ikon
                            </label>
                            <input
                              type="text"
                              maxLength={8}
                              value={editKegDraft.ikon}
                              onChange={(e) =>
                                setEditKegDraft((p) => ({ ...p, ikon: e.target.value }))
                              }
                              className={`${editInputCls} text-center`}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Status
                            </label>
                            <select
                              value={editKegDraft.status}
                              onChange={(e) =>
                                setEditKegDraft((p) => ({ ...p, status: e.target.value }))
                              }
                              className={`${editInputCls} font-bold`}
                            >
                              {STATUS_KEGIATAN_OPTIONS.map((st) => (
                                <option key={st.id} value={st.id}>
                                  {st.id}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-4">
                            <label className="block text-[10px] font-bold text-[var(--text-secondary)] mb-1">
                              Deskripsi
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_DESK_LEN}
                              value={editKegDraft.deskripsi}
                              onChange={(e) =>
                                setEditKegDraft((p) => ({ ...p, deskripsi: e.target.value }))
                              }
                              className={editInputCls}
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingEdit || !isOnline}
                            onClick={() => handleSimpanEditKegiatan(item.id)}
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
                              setEditingKegId(null);
                              setEditKegDraft(null);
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

      {/* ==================== TAB 2: KELOLA MAKRAB ==================== */}
      {activeTab === 'makrab' && canManageMakrab && (
        <div className="space-y-5">
          {/* Ringkasan Dana Makrab */}
          <div className="hero-pattern hero-glow-border rounded-2xl p-4 sm:p-5 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-[#38BDF8]">
                Malam Keakraban {kodeKelas} • {makrabInfo.status}
              </span>
              <p className="text-xl font-extrabold text-white tabular-nums">
                Rp {makrabStats.dana.toLocaleString('id-ID')}
              </p>
              <p className="text-xs text-[#CBD5E1] tabular-nums">
                Lunas: {makrabStats.lunas} • DP 50%: {makrabStats.dp} • Belum: {makrabStats.belum}{' '}
                ({makrabStats.pct}%)
              </p>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'peserta', label: 'Pembayaran', icon: Wallet },
                { id: 'konsumsi', label: 'Konsumsi', icon: Utensils },
                { id: 'koordinator', label: 'Panitia', icon: Users },
                { id: 'info', label: 'Info', icon: MapPin },
              ].map((sub) => {
                const IconComp = sub.icon;
                const active = makrabSubTab === sub.id;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setMakrabSubTab(sub.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors duration-150 active:scale-95 cursor-pointer ${
                      active
                        ? 'bg-[#2563EB] text-white border border-[#3B82F6]'
                        : 'btn-hero-solid'
                    }`}
                  >
                    <IconComp className="w-3.5 h-3.5" />
                    <span>{sub.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* SUB-TAB 1: PEMBAYARAN PESERTA */}
          {makrabSubTab === 'peserta' && (
            <div className="space-y-4">
              <form
                onSubmit={handleTambahPesertaMakrab}
                className="surface-sub p-4 rounded-2xl flex flex-col sm:flex-row gap-2.5"
              >
                <input
                  type="text"
                  list="admin-makrab-mhs-list"
                  maxLength={MAX_NAMA_LEN}
                  value={pesertaNama}
                  aria-label="Nama peserta makrab"
                  onChange={(e) => setPesertaNama(e.target.value)}
                  placeholder="Pilih atau ketik nama peserta..."
                  className="flex-1 px-3.5 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                />
                <select
                  value={pesertaStatus}
                  aria-label="Status pembayaran awal"
                  onChange={(e) => setPesertaStatus(e.target.value)}
                  className="px-3 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)]"
                >
                  {PAYMENT_STATUS_OPTIONS.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.label}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  disabled={saving || !isOnline}
                  className="btn-success tactile-btn px-4 py-2 text-xs font-extrabold shrink-0"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  <span>Tambah</span>
                </button>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="segmented-control text-[11px] font-bold" role="group">
                  {[
                    { id: 'ALL', label: 'Semua', count: makrabStats.total },
                    { id: 'LUNAS', label: 'Lunas', count: makrabStats.lunas },
                    { id: 'DP 50%', label: 'DP', count: makrabStats.dp },
                    { id: 'BELUM', label: 'Belum', count: makrabStats.belum },
                  ].map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      aria-pressed={pesertaFilter === st.id}
                      onClick={() => setPesertaFilter(st.id)}
                      className={`px-2.5 py-1 rounded-lg transition-colors duration-150 cursor-pointer tabular-nums ${
                        pesertaFilter === st.id
                          ? 'bg-[var(--accent-royal)] text-white'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {st.label}
                      {st.count > 0 ? ` (${st.count})` : ''}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 flex-1 sm:flex-initial">
                  <div className="relative flex-1 sm:w-44">
                    <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      maxLength={80}
                      value={pesertaSearch}
                      aria-label="Cari peserta makrab"
                      onChange={(e) => setPesertaSearch(e.target.value)}
                      placeholder="Cari peserta..."
                      className="w-full pl-8 pr-8 py-1.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                    />
                    {pesertaSearch && (
                      <button
                        type="button"
                        onClick={() => setPesertaSearch('')}
                        aria-label="Hapus pencarian"
                        className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {filteredMakrabList.length > 0 && (
                    <button
                      type="button"
                      onClick={handleCopyRekapMakrab}
                      className={`${
                        copiedRekap ? 'btn-success' : 'btn-primary tactile-btn'
                      } px-3 py-1.5 text-xs shrink-0`}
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
              </div>

              <span className="sr-only" aria-live="polite">
                {filteredMakrabList.length} peserta Makrab ditampilkan
              </span>

              {filteredMakrabList.length === 0 ? (
                <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
                  {makrabList.length === 0
                    ? 'Belum ada peserta Makrab.'
                    : 'Peserta tidak ditemukan.'}
                </div>
              ) : (
                <div className="surface-widget divide-y divide-[var(--border-widget)] rounded-2xl overflow-hidden">
                  {filteredMakrabList.map((p, idx) => {
                    const stMeta =
                      PAYMENT_STATUS_OPTIONS.find((opt) => opt.id === p.status) ||
                      PAYMENT_STATUS_OPTIONS[2];
                    return (
                      <div
                        key={p.id}
                        className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs hover:bg-[var(--surface-sub)] transition-colors duration-150"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="text-[var(--text-muted)] font-mono w-6 tabular-nums">
                            {idx + 1}.
                          </span>
                          <span className="font-bold text-[var(--text-primary)] truncate">
                            {p.nama}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <select
                            aria-label={`Status bayar ${p.nama}`}
                            disabled={busyId === p.id || !isOnline}
                            value={p.status}
                            onChange={(e) => handleUbahStatusPeserta(p, e.target.value)}
                            className={`px-2.5 py-1.5 rounded-full text-[11px] font-extrabold cursor-pointer focus:outline-none disabled:opacity-60 ${stMeta.badgeCls}`}
                          >
                            {PAYMENT_STATUS_OPTIONS.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => handleHapusPeserta(p)}
                            title="Hapus peserta"
                            aria-label={`Hapus ${p.nama}`}
                            className="w-9 h-9 rounded-xl badge-danger active:scale-95 flex items-center justify-center cursor-pointer transition-transform duration-150 disabled:opacity-50"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 2: KONSUMSI */}
          {makrabSubTab === 'konsumsi' && (
            <div className="space-y-4">
              <form
                onSubmit={handleTambahKonsumsi}
                className="surface-sub p-4 rounded-2xl grid grid-cols-1 sm:grid-cols-3 gap-2.5"
              >
                <input
                  type="text"
                  maxLength={MAX_NAMA_LEN}
                  value={menuNama}
                  aria-label="Nama menu konsumsi"
                  onChange={(e) => setMenuNama(e.target.value)}
                  placeholder="Nama menu / logistik *"
                  className={inputCls}
                />
                <input
                  type="text"
                  maxLength={MAX_DIVISI_LEN}
                  value={menuDivisi}
                  aria-label="Divisi penanggung jawab"
                  onChange={(e) => setMenuDivisi(e.target.value)}
                  placeholder="Divisi / PJ"
                  className={inputCls}
                />
                <button
                  type="submit"
                  disabled={saving || !isOnline}
                  className="btn-success tactile-btn px-4 py-2 text-xs font-extrabold"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  <span>Tambah</span>
                </button>
              </form>

              {konsumsiList.length === 0 ? (
                <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
                  Belum ada konsumsi.
                </div>
              ) : (
                <div className="surface-widget divide-y divide-[var(--border-widget)] rounded-2xl overflow-hidden">
                  {konsumsiList.map((item) => (
                    <div
                      key={item.id}
                      className="px-4 py-3 flex items-center justify-between gap-2 text-xs hover:bg-[var(--surface-sub)] transition-colors duration-150"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Utensils className="w-4 h-4 text-[var(--accent-cyan)] shrink-0" />
                        <span className="font-bold text-[var(--text-primary)] truncate">
                          {item.namamenu}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="badge-indigo px-2.5 py-0.5 rounded-full font-bold">
                          {item.divisi}
                        </span>
                        <button
                          type="button"
                          disabled={!isOnline}
                          onClick={() => handleHapusKonsumsi(item)}
                          title="Hapus menu"
                          aria-label={`Hapus menu ${item.namamenu}`}
                          className="w-9 h-9 rounded-xl badge-danger active:scale-95 flex items-center justify-center cursor-pointer transition-transform duration-150 disabled:opacity-50"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 3: KOORDINATOR / PANITIA */}
          {makrabSubTab === 'koordinator' && (
            <div className="space-y-4">
              <form
                onSubmit={handleTambahKoordinator}
                className="surface-sub p-4 rounded-2xl grid grid-cols-1 sm:grid-cols-3 gap-2.5"
              >
                <input
                  type="text"
                  maxLength={MAX_POSISI_LEN}
                  value={koorPosisi}
                  aria-label="Posisi koordinator"
                  onChange={(e) => setKoorPosisi(e.target.value)}
                  placeholder="Divisi / Posisi (mis: Ketua Panitia) *"
                  className={inputCls}
                />
                <input
                  type="text"
                  list="admin-makrab-mhs-list"
                  maxLength={MAX_NAMA_LEN}
                  value={koorNama}
                  aria-label="Nama koordinator"
                  onChange={(e) => setKoorNama(e.target.value)}
                  placeholder="Nama koordinator *"
                  className={inputCls}
                />
                <button
                  type="submit"
                  disabled={saving || !isOnline}
                  className="btn-success tactile-btn px-4 py-2 text-xs font-extrabold"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  <span>Tambah</span>
                </button>
              </form>

              {koordinatorList.length === 0 ? (
                <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center text-xs text-[var(--text-muted)]">
                  Belum ada panitia.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {koordinatorList.map((item) => (
                    <div
                      key={item.id}
                      className="surface-widget p-4 rounded-2xl flex items-center justify-between gap-2 hover:border-[var(--accent-royal-border)] transition-colors duration-150"
                    >
                      <div className="min-w-0">
                        <span className="badge-indigo text-[10px] font-extrabold uppercase tracking-wide px-2 py-0.5 rounded-md inline-block">
                          {item.posisi}
                        </span>
                        <p className="font-extrabold text-sm text-[var(--text-primary)] truncate mt-1.5">
                          {item.nama}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!isOnline}
                        onClick={() => handleHapusKoordinator(item)}
                        title="Hapus koordinator"
                        aria-label={`Hapus koordinator ${item.nama}`}
                        className="w-9 h-9 rounded-xl badge-danger active:scale-95 flex items-center justify-center cursor-pointer shrink-0 transition-transform duration-150 disabled:opacity-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 4: INFO, STATUS & NOMINAL MAKRAB */}
          {makrabSubTab === 'info' && (
            <form
              onSubmit={handleSimpanMakrabInfo}
              className="surface-sub p-5 rounded-2xl space-y-3.5"
            >
              <h3 className="font-extrabold text-[var(--text-primary)] text-sm">Info Makrab</h3>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Status Makrab
                  </label>
                  <select
                    value={infoStatus}
                    onChange={(e) => {
                      setInfoDirty(true);
                      setInfoStatus(e.target.value);
                    }}
                    className={`${inputCls} font-bold`}
                  >
                    {STATUS_KEGIATAN_OPTIONS.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.id}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Waktu Pelaksanaan
                  </label>
                  <div className="relative">
                    <Calendar className="w-4 h-4 text-[var(--accent-cyan)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      maxLength={MAX_WAKTU_LEN}
                      value={infoWaktu}
                      onChange={(e) => {
                        setInfoDirty(true);
                        setInfoWaktu(e.target.value);
                      }}
                      placeholder="Sabtu - Minggu, 14–15 Des"
                      className={`${inputCls} pl-9`}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Nominal Lunas (Rp)
                  </label>
                  <input
                    type="number"
                    min={1000}
                    max={10000000}
                    step={1000}
                    value={infoNominal}
                    onChange={(e) => {
                      setInfoDirty(true);
                      setInfoNominal(e.target.value);
                    }}
                    className={`${inputCls} font-mono tabular-nums`}
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Nominal DP 50% (Rp)
                  </label>
                  <input
                    type="number"
                    min={1000}
                    max={10000000}
                    step={1000}
                    value={infoNominalDp}
                    onChange={(e) => {
                      setInfoDirty(true);
                      setInfoNominalDp(e.target.value);
                    }}
                    className={`${inputCls} font-mono tabular-nums`}
                  />
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                    Lokasi / Link Google Maps (HTTPS)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      maxLength={MAX_LOKASI_LEN}
                      value={infoLokasi}
                      onChange={(e) => {
                        setInfoDirty(true);
                        setInfoLokasi(e.target.value);
                      }}
                      placeholder="Villa Puncak atau https://maps.app.goo.gl/..."
                      className={inputCls}
                    />
                    {safeInfoLokasiUrl && (
                      <a
                        href={safeInfoLokasiUrl}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        aria-label="Buka tautan lokasi"
                        className="btn-ghost w-10 h-10 p-0 shrink-0"
                      >
                        <ExternalLink className="w-4 h-4 text-[var(--accent-royal)]" />
                      </a>
                    )}
                  </div>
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
                  <Check className="w-4 h-4" />
                )}
                <span>{saving ? 'Menyimpan...' : 'Simpan'}</span>
              </button>
            </form>
          )}
        </div>
      )}

      <datalist id="admin-makrab-mhs-list">
        {mahasiswaList.map((m) => (
          <option key={m.id || m.nim} value={m.nama} />
        ))}
      </datalist>
    </div>
  );
}