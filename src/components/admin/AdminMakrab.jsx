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
  copyToClipboard,
  createDebouncedFn,
  emitPortalEvent,
  normalizeEmail,
  readSecureStorageJson,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  verifyAuthorizedAdmin,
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
  X,
} from 'lucide-react';

const KEGIATAN_CACHE_KEY = 'sifp013_admin_kegiatan_cache_v3';
const LEGACY_KEGIATAN_CACHE_KEY = 'sifp013_admin_kegiatan_cache_v2';
const MAKRAB_INFO_CACHE_KEY = 'makrab_info_cache';
const MAKRAB_STATUS_CACHE_KEY = 'makrab_status_cache';

const KEGIATAN_COLUMNS = 'id, nama, ikon, deskripsi, status';
const MAKRAB_COLUMNS = 'id, nama, status';
const KONSUMSI_COLUMNS = 'id, namamenu, divisi, created_at';
const KOORDINATOR_COLUMNS = 'id, posisi, nama';

const STATUS_KEGIATAN_OPTIONS = [
  { id: 'On Progress', badgeCls: 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/45' },
  { id: 'Coming Soon', badgeCls: 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]' },
  { id: 'Selesai', badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  { id: 'Cancelled', badgeCls: 'bg-rose-50 text-rose-700 border-rose-200' },
];

const PAYMENT_STATUS_OPTIONS = [
  { id: 'LUNAS', label: 'LUNAS', badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  { id: 'DP 50%', label: 'DP 50%', badgeCls: 'bg-amber-50 text-amber-800 border-amber-200' },
  { id: 'BELUM', label: 'Belum Bayar', badgeCls: 'bg-[#E8F0F8] text-[#64748B] border-[#D3E1F0]' },
];

const ICON_PRESETS = ['📌', '🏕️', '🎓', '🤝', '🏆', '🎉', '📢', '🍽️'];

const DEFAULT_MAKRAB_INFO = {
  waktu: 'Sabtu - Minggu (Menyesuaikan)',
  lokasi: 'Kawasan Wisata / Vila',
  status: 'On Progress',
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
  return {
    waktu: sanitizeSingle(raw.waktu || DEFAULT_MAKRAB_INFO.waktu, MAX_WAKTU_LEN),
    lokasi: sanitizeSingle(raw.lokasi || DEFAULT_MAKRAB_INFO.lokasi, MAX_LOKASI_LEN),
    status: normalizeStatus(raw.status || DEFAULT_MAKRAB_INFO.status),
  };
}

function formatSafeDbError(err, fallbackMsg) {
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('row-level security') || msg.includes('permission') || msg.includes('42501')) {
    return `${fallbackMsg} (izin ditolak).`;
  }
  if (msg.includes('network') || msg.includes('fetch') || msg.includes('timeout')) {
    return `${fallbackMsg} (gangguan koneksi).`;
  }
  return fallbackMsg;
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
  requireAllScope = false,
}) {
  if (!isSupabaseConfigured) return false;

  const adminCheck = await verifyAuthorizedAdmin(supabase);
  if (adminCheck.authorized) return true;
  if (isAdminProp) return false;

  try {
    const { data, error } = await supabase.auth.getUser();
    const userEmail = normalizeEmail(data?.user?.email || '');
    if (error || !userEmail) return false;

    const { data: roleRows, error: roleErr } = await supabase
      .from('user_roles')
      .select('id, kegiatan_id')
      .ilike('user_email', userEmail)
      .eq('role', 'panitia');

    if (roleErr || !Array.isArray(roleRows) || roleRows.length === 0) return false;

    const hasGlobalPanitia = roleRows.some((r) => !r.kegiatan_id);
    if (hasGlobalPanitia) return true;
    if (requireAllScope) return false;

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
  const aktifSmt = Number(portalCtx?.aktifSmt) || 3;
  const kodeKelas = `${String(aktifSmt).padStart(2, '0')}SIFP013`;

  const [initialCache] = useState(() => readAdminKegiatanCache());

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

  const [activeTab, setActiveTab] = useState('kegiatan'); // 'kegiatan' | 'makrab'
  const [makrabSubTab, setMakrabSubTab] = useState('peserta'); // 'peserta' | 'konsumsi' | 'koordinator' | 'info'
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
  const [filterStatusKeg, setFilterStatusKeg] = useState('all'); // 'all' | 'active' | 'done'
  const [searchKeg, setSearchKeg] = useState('');
  const deferredSearchKeg = useDeferredValue(searchKeg);

  // Form Tambah Kegiatan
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
  const [pesertaFilter, setPesertaFilter] = useState('ALL'); // 'ALL' | 'LUNAS' | 'DP 50%' | 'BELUM'

  // Form Makrab — Konsumsi
  const [menuNama, setMenuNama] = useState('');
  const [menuDivisi, setMenuDivisi] = useState('Panitia Konsumsi');

  // Form Makrab — Koordinator
  const [koorPosisi, setKoorPosisi] = useState('');
  const [koorNama, setKoorNama] = useState('');

  // Form Makrab — Info & Status
  const [infoWaktu, setInfoWaktu] = useState(
    () => initialCache?.makrabInfo?.waktu || DEFAULT_MAKRAB_INFO.waktu
  );
  const [infoLokasi, setInfoLokasi] = useState(
    () => initialCache?.makrabInfo?.lokasi || DEFAULT_MAKRAB_INFO.lokasi
  );
  const [infoStatus, setInfoStatus] = useState(
    () => initialCache?.makrabInfo?.status || DEFAULT_MAKRAB_INFO.status
  );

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

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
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
        supabase.from('kegiatan').select(KEGIATAN_COLUMNS).order('nama', { ascending: true }),
        supabase.from('makrab').select(MAKRAB_COLUMNS).order('nama', { ascending: true }),
        supabase
          .from('konsumsi_makrab')
          .select(KONSUMSI_COLUMNS)
          .order('created_at', { ascending: true }),
        supabase
          .from('koordinator_makrab')
          .select(KOORDINATOR_COLUMNS)
          .order('posisi', { ascending: true }),
        supabase.from('pengaturan').select('data').eq('id', 'makrab_info').maybeSingle(),
        supabase.from('mahasiswa').select('id, nim, nama').order('nama', { ascending: true }),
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
        setInfoWaktu(nextInfo.waktu);
        setInfoLokasi(nextInfo.lokasi);
        setInfoStatus(nextInfo.status);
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

    const channel = isSupabaseConfigured
      ? supabase
          .channel(`admin-makrab-sync-${Date.now()}`)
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
          .subscribe()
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
      debouncedFetch.cancel();
      window.removeEventListener('storage', handleStorage);
      if (channel) supabase.removeChannel(channel);
    };
  }, [fetchAll]);

  // ==================== CRUD KEGIATAN (public.kegiatan) ====================
  const handleTambahKegiatan = async (e) => {
    e.preventDefault();
    if (!hasAllKegiatanScope || savingRef.current || !isSupabaseConfigured) return;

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
        requireAllScope: true,
      });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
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
        throw error || new Error('42501');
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
      showAlert?.(formatSafeDbError(err, 'Gagal menyimpan kegiatan.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleQuickStatusKegiatan = async (item, nextStatus) => {
    if (!canManageKegiatan(item.id) || item.status === nextStatus || busyId === item.id) return;
    if (!isSupabaseConfigured) return;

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
        throw error || new Error('42501');
      }

      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.(`Status "${item.nama}": ${safeStatus}.`, 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal mengubah status kegiatan.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyId('');
    }
  };

  const handleSimpanEditKegiatan = async (id) => {
    if (!canManageKegiatan(id) || savingEditRef.current || !editKegDraft || !isSupabaseConfigured) {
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
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setEditingKegId(null);
        setEditKegDraft(null);
      }
      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.('Kegiatan diperbarui.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal memperbarui kegiatan.'), 'error');
    } finally {
      savingEditRef.current = false;
      if (isMountedRef.current) setSavingEdit(false);
    }
  };

  const handleHapusKegiatan = (item) => {
    if (!hasAllKegiatanScope || !isSupabaseConfigured) return;
    showConfirm?.(
      `Hapus kegiatan "${item.nama}"?`,
      async () => {
        try {
          const allowed = await verifyPanitiaOrAdminAccess({
            isAdminProp: isAdmin,
            requireAllScope: true,
          });
          if (!allowed) {
            showAlert?.('Akses ditolak.', 'error');
            return;
          }

          const { data: deletedRows, error } = await supabase
            .from('kegiatan')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || new Error('42501');
          }

          await fetchAll();
          broadcastKegiatanSync();
          showAlert?.('Kegiatan dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus kegiatan.'), 'error');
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

    const cleanNama = sanitizeSingle(pesertaNama, MAX_NAMA_LEN);
    if (!cleanNama) {
      showAlert?.('Nama peserta wajib diisi.', 'error');
      return;
    }
    if (makrabList.some((p) => p.nama.toLowerCase() === cleanNama.toLowerCase())) {
      showAlert?.('Peserta sudah terdaftar.', 'error');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({ isAdminProp: isAdmin });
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
        throw error || new Error('42501');
      }

      if (isMountedRef.current) setPesertaNama('');
      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.('Peserta ditambahkan.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal menambah peserta.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleUbahStatusPeserta = async (item, nextStatus) => {
    if (!canManageMakrab || busyId === item.id || !isSupabaseConfigured) return;
    const safeStatus = normalizePaymentStatus(nextStatus);
    if (item.status === safeStatus) return;

    setBusyId(item.id);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({ isAdminProp: isAdmin });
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
        throw error || new Error('42501');
      }

      await fetchAll();
      broadcastKegiatanSync();
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal mengubah status bayar.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyId('');
    }
  };

  const handleHapusPeserta = (item) => {
    if (!canManageMakrab || !isSupabaseConfigured) return;
    showConfirm?.(
      `Keluarkan ${item.nama} dari daftar peserta Makrab?`,
      async () => {
        try {
          const allowed = await verifyPanitiaOrAdminAccess({ isAdminProp: isAdmin });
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
            throw error || new Error('42501');
          }

          await fetchAll();
          broadcastKegiatanSync();
          showAlert?.('Peserta dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus peserta.'), 'error');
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

    const cleanMenu = sanitizeSingle(menuNama, MAX_NAMA_LEN);
    const cleanDivisi = sanitizeSingle(menuDivisi, MAX_DIVISI_LEN) || 'Panitia Konsumsi';
    if (!cleanMenu) {
      showAlert?.('Nama menu wajib diisi.', 'error');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({ isAdminProp: isAdmin });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('konsumsi_makrab')
        .insert([{ namamenu: cleanMenu, divisi: cleanDivisi }])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) setMenuNama('');
      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.('Menu konsumsi ditambahkan.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal menambah konsumsi.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleHapusKonsumsi = (item) => {
    if (!canManageMakrab || !isSupabaseConfigured) return;
    showConfirm?.(
      `Hapus menu "${item.namamenu}"?`,
      async () => {
        try {
          const allowed = await verifyPanitiaOrAdminAccess({ isAdminProp: isAdmin });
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
            throw error || new Error('42501');
          }

          await fetchAll();
          broadcastKegiatanSync();
          showAlert?.('Menu dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus menu.'), 'error');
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

    const cleanPosisi = sanitizeSingle(koorPosisi, MAX_POSISI_LEN);
    const cleanNama = sanitizeSingle(koorNama, MAX_NAMA_LEN);
    if (!cleanPosisi || !cleanNama) {
      showAlert?.('Posisi dan nama koordinator wajib diisi.', 'error');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({ isAdminProp: isAdmin });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('koordinator_makrab')
        .insert([{ posisi: cleanPosisi, nama: cleanNama }])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || new Error('42501');
      }

      if (isMountedRef.current) {
        setKoorPosisi('');
        setKoorNama('');
      }
      await fetchAll();
      broadcastKegiatanSync();
      showAlert?.('Koordinator ditambahkan.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal menambah koordinator.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleHapusKoordinator = (item) => {
    if (!canManageMakrab || !isSupabaseConfigured) return;
    showConfirm?.(
      `Hapus ${item.nama} (${item.posisi}) dari daftar panitia?`,
      async () => {
        try {
          const allowed = await verifyPanitiaOrAdminAccess({ isAdminProp: isAdmin });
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
            throw error || new Error('42501');
          }

          await fetchAll();
          broadcastKegiatanSync();
          showAlert?.('Koordinator dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus koordinator.'), 'error');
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

    const cleanWaktu = sanitizeSingle(infoWaktu, MAX_WAKTU_LEN) || DEFAULT_MAKRAB_INFO.waktu;
    const cleanLokasi = sanitizeSingle(infoLokasi, MAX_LOKASI_LEN) || DEFAULT_MAKRAB_INFO.lokasi;
    const safeStatus = normalizeStatus(infoStatus);

    const payload = {
      waktu: cleanWaktu,
      lokasi: cleanLokasi,
      status: safeStatus,
    };

    savingRef.current = true;
    setSaving(true);
    try {
      const allowed = await verifyPanitiaOrAdminAccess({ isAdminProp: isAdmin });
      if (!allowed) {
        showAlert?.('Akses ditolak.', 'error');
        return;
      }

      const { error } = await supabase
        .from('pengaturan')
        .upsert({ id: 'makrab_info', data: payload }, { onConflict: 'id' });

      if (error) throw error;

      if (isMountedRef.current) setMakrabInfo(payload);
      await fetchAll();
      broadcastKegiatanSync(payload);
      showAlert?.('Info Makrab disimpan.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal menyimpan info Makrab.'), 'error');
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

  const makrabStats = useMemo(() => {
    let lunas = 0;
    let dp = 0;
    let belum = 0;
    let dana = 0;

    makrabList.forEach((p) => {
      if (p.status === 'LUNAS') {
        lunas += 1;
        dana += 200000;
      } else if (p.status === 'DP 50%') {
        dp += 1;
        dana += 100000;
      } else {
        belum += 1;
      }
    });

    const total = makrabList.length;
    const pct = total > 0 ? Math.round(((lunas + dp) / total) * 100) : 0;
    return { total, lunas, dp, belum, dana, pct };
  }, [makrabList]);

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

  const safeInfoLokasiUrl = sanitizeHttpUrl(infoLokasi);

  const inputCls =
    'w-full px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-sm text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] transition-all';

  return (
    <div className="animate-fade-in space-y-5">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#D3E1F0]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="text-xs text-[#0B1324] font-bold flex items-center gap-1.5 bg-[#E8F0F8] hover:bg-[#0A1326] hover:text-[#7DD3FC] border border-[#B8CCE0] px-3.5 py-2 rounded-xl w-fit transition-all duration-200 active:scale-[0.98] group cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
            <span>Menu Admin</span>
          </button>

          <div className="inline-flex p-1 rounded-xl bg-[#E8F0F8] border border-[#D3E1F0]">
            <button
              type="button"
              aria-pressed={activeTab === 'kegiatan'}
              onClick={() => setActiveTab('kegiatan')}
              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'kegiatan'
                  ? 'bg-[#0A1326] text-[#7DD3FC] shadow-2xs'
                  : 'text-[#334155] hover:text-[#0B1324]'
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" />
              <span>Agenda Kelas</span>
            </button>

            {canManageMakrab && (
              <button
                type="button"
                aria-pressed={activeTab === 'makrab'}
                onClick={() => setActiveTab('makrab')}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition cursor-pointer ${
                  activeTab === 'makrab'
                    ? 'bg-[#0A1326] text-[#7DD3FC] shadow-2xs'
                    : 'text-[#334155] hover:text-[#0B1324]'
                }`}
              >
                <Tent className="w-3.5 h-3.5" />
                <span>Kelola Makrab</span>
              </button>
            )}
          </div>
        </div>

        <span className="text-xs font-extrabold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-3 py-1 rounded-full w-fit">
          Makrab: {makrabInfo.status}
        </span>
      </div>

      {/* ==================== TAB 1: AGENDA KEGIATAN KELAS ==================== */}
      {activeTab === 'kegiatan' && (
        <div className="space-y-5">
          {hasAllKegiatanScope && (
            <form
              onSubmit={handleTambahKegiatan}
              className="bg-[#E8F0F8]/75 p-5 rounded-2xl border border-[#D3E1F0] space-y-3.5"
            >
              <h3 className="font-extrabold text-[#0B1324] text-sm">Tambah Kegiatan Kelas</h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">Ikon</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      maxLength={8}
                      value={kegIkon}
                      onChange={(e) => setKegIkon(e.target.value)}
                      className="w-16 px-2.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-center text-sm"
                    />
                    <div className="flex flex-wrap gap-1">
                      {ICON_PRESETS.slice(0, 4).map((ic) => (
                        <button
                          key={ic}
                          type="button"
                          onClick={() => setKegIkon(ic)}
                          className={`w-7 h-7 rounded-lg border text-sm flex items-center justify-center cursor-pointer ${
                            kegIkon === ic
                              ? 'bg-[#0A1326] border-[#38BDF8]'
                              : 'bg-white border-[#D3E1F0] hover:bg-[#F0F9FF]'
                          }`}
                        >
                          {ic}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">Status</label>
                  <select
                    value={kegStatus}
                    onChange={(e) => setKegStatus(e.target.value)}
                    className={`${inputCls} font-bold text-[#0369A1]`}
                  >
                    {STATUS_KEGIATAN_OPTIONS.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.id}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2 lg:col-span-4">
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">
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
                disabled={saving}
                className="bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] text-[#7DD3FC] border border-[#38BDF8]/45 font-bold px-5 py-2.5 rounded-xl text-xs inline-flex items-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-60 cursor-pointer shadow-2xs"
              >
                {saving ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
                ) : (
                  <Plus className="w-4 h-4 text-[#38BDF8]" />
                )}
                <span>{saving ? 'Menyimpan...' : 'Simpan Kegiatan'}</span>
              </button>
            </form>
          )}

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 shrink-0">
                <CalendarDays className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-extrabold text-[#0B1324] tabular-nums">
                  Daftar Kegiatan ({visibleKegiatanList.length})
                </h3>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Sinkron otomatis ke tab Kegiatan & widget Beranda.
                </p>
              </div>
            </div>

            {scopedKegiatanList.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-xl bg-[#F3F7FC] p-1 border border-[#D3E1F0]">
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
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition cursor-pointer tabular-nums ${
                        filterStatusKeg === tab.id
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
                    value={searchKeg}
                    aria-label="Cari kegiatan"
                    onChange={(e) => setSearchKeg(e.target.value)}
                    placeholder="Cari kegiatan..."
                    className="w-full pl-8 pr-7 py-2 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-xs text-[#0B1324] focus:bg-white focus:outline-none focus:border-[#38BDF8]"
                  />
                  {searchKeg && (
                    <button
                      type="button"
                      onClick={() => setSearchKeg('')}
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
            <div className="space-y-3 animate-pulse" aria-hidden="true">
              {[1, 2].map((n) => (
                <div key={n} className="h-24 rounded-2xl bg-[#E8F0F8]/70" />
              ))}
            </div>
          ) : visibleKegiatanList.length === 0 ? (
            <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
              {scopedKegiatanList.length === 0
                ? 'Belum ada kegiatan terdaftar.'
                : 'Kegiatan tidak ditemukan.'}
            </div>
          ) : (
            <div className="space-y-3">
              {visibleKegiatanList.map((item, idx) => {
                const isEditing = editingKegId === item.id && editKegDraft;
                const statusMeta =
                  STATUS_KEGIATAN_OPTIONS.find((s) => s.id === item.status) ||
                  STATUS_KEGIATAN_OPTIONS[0];

                return (
                  <div
                    key={item.id}
                    style={{ animationDelay: `${Math.min(idx, 8) * 25}ms` }}
                    className="animate-card-enter card-elevated p-4 rounded-2xl border border-[#D3E1F0] hover:border-[#38BDF8]/60 transition-colors"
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
                                    ? 'line-through text-[#64748B]'
                                    : 'text-[#0B1324]'
                                }`}
                              >
                                {item.nama}
                              </h4>
                              <select
                                aria-label={`Ubah status ${item.nama}`}
                                disabled={busyId === item.id}
                                value={item.status}
                                onChange={(e) => handleQuickStatusKegiatan(item, e.target.value)}
                                className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full border cursor-pointer focus:outline-none disabled:opacity-60 ${statusMeta.badgeCls}`}
                              >
                                {STATUS_KEGIATAN_OPTIONS.map((st) => (
                                  <option key={st.id} value={st.id}>
                                    {st.id}
                                  </option>
                                ))}
                              </select>
                            </div>
                            {item.deskripsi && (
                              <p className="text-xs text-[#334155] leading-relaxed">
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
                            className="text-xs bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] font-bold px-3 py-1.5 rounded-xl hover:bg-[#0EA5E9] hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>

                          {hasAllKegiatanScope && (
                            <button
                              type="button"
                              onClick={() => handleHapusKegiatan(item)}
                              className="text-xs bg-rose-50 text-rose-700 border border-rose-200 font-bold px-3 py-1.5 rounded-xl hover:bg-rose-600 hover:text-white transition-colors inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Hapus</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3 bg-[#E8F0F8]/75 p-3.5 rounded-xl border border-[#D3E1F0]">
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Nama Kegiatan
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_NAMA_LEN}
                              value={editKegDraft.nama}
                              onChange={(e) =>
                                setEditKegDraft((p) => ({ ...p, nama: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0B1324]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Ikon
                            </label>
                            <input
                              type="text"
                              maxLength={8}
                              value={editKegDraft.ikon}
                              onChange={(e) =>
                                setEditKegDraft((p) => ({ ...p, ikon: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-center"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Status
                            </label>
                            <select
                              value={editKegDraft.status}
                              onChange={(e) =>
                                setEditKegDraft((p) => ({ ...p, status: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs font-bold text-[#0369A1]"
                            >
                              {STATUS_KEGIATAN_OPTIONS.map((st) => (
                                <option key={st.id} value={st.id}>
                                  {st.id}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-4">
                            <label className="block text-[10px] font-bold text-[#334155] mb-1">
                              Deskripsi
                            </label>
                            <input
                              type="text"
                              maxLength={MAX_DESK_LEN}
                              value={editKegDraft.deskripsi}
                              onChange={(e) =>
                                setEditKegDraft((p) => ({ ...p, deskripsi: e.target.value }))
                              }
                              className="w-full px-3 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324]"
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => handleSimpanEditKegiatan(item.id)}
                            className="bg-gradient-to-r from-[#0A1326] to-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-bold px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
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
                              setEditingKegId(null);
                              setEditKegDraft(null);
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
      )}

      {/* ==================== TAB 2: KELOLA MAKRAB ==================== */}
      {activeTab === 'makrab' && canManageMakrab && (
        <div className="space-y-5">
          {/* Ringkasan Dana Makrab */}
          <div className="rounded-2xl bg-gradient-to-r from-[#060A14] via-[#0A1326] to-[#111E38] border border-[#38BDF8]/35 p-4 sm:p-5 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-[#7DD3FC]">
                Malam Keakraban {kodeKelas} • {makrabInfo.status}
              </span>
              <p className="text-xl font-extrabold text-white tabular-nums">
                Rp {makrabStats.dana.toLocaleString('id-ID')}
              </p>
              <p className="text-xs text-[#B8CCE0] tabular-nums">
                Lunas: {makrabStats.lunas} • DP 50%: {makrabStats.dp} • Belum: {makrabStats.belum}{' '}
                ({makrabStats.pct}%)
              </p>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'peserta', label: 'Pembayaran', icon: Wallet },
                { id: 'konsumsi', label: 'Konsumsi', icon: Utensils },
                { id: 'koordinator', label: 'Panitia', icon: Users },
                { id: 'info', label: 'Info & Status', icon: MapPin },
              ].map((sub) => {
                const IconComp = sub.icon;
                const active = makrabSubTab === sub.id;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setMakrabSubTab(sub.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 border transition cursor-pointer ${
                      active
                        ? 'bg-[#38BDF8] text-[#060A14] border-[#38BDF8]'
                        : 'bg-white/10 text-[#E0F2FE] border-white/15 hover:bg-white/15'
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
                className="bg-[#E8F0F8]/75 p-4 rounded-2xl border border-[#D3E1F0] flex flex-col sm:flex-row gap-2.5"
              >
                <input
                  type="text"
                  list="admin-makrab-mhs-list"
                  maxLength={MAX_NAMA_LEN}
                  value={pesertaNama}
                  aria-label="Nama peserta makrab"
                  onChange={(e) => setPesertaNama(e.target.value)}
                  placeholder="Pilih atau ketik nama peserta..."
                  className="flex-1 px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs sm:text-sm text-[#0B1324] focus:outline-none focus:border-[#38BDF8]"
                />
                <select
                  value={pesertaStatus}
                  aria-label="Status pembayaran awal"
                  onChange={(e) => setPesertaStatus(e.target.value)}
                  className="px-3 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs font-bold text-[#0B1324]"
                >
                  {PAYMENT_STATUS_OPTIONS.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.label}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#0A1326] to-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Tambah</span>
                </button>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-xl bg-[#F3F7FC] p-1 border border-[#D3E1F0] text-[11px] font-bold">
                  {[
                    { id: 'ALL', label: `Semua (${makrabStats.total})` },
                    { id: 'LUNAS', label: `Lunas (${makrabStats.lunas})` },
                    { id: 'DP 50%', label: `DP (${makrabStats.dp})` },
                    { id: 'BELUM', label: `Belum (${makrabStats.belum})` },
                  ].map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      aria-pressed={pesertaFilter === st.id}
                      onClick={() => setPesertaFilter(st.id)}
                      className={`px-2.5 py-1 rounded-lg transition cursor-pointer tabular-nums ${
                        pesertaFilter === st.id
                          ? 'bg-[#0A1326] text-[#7DD3FC]'
                          : 'text-[#334155] hover:text-[#0B1324]'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 flex-1 sm:flex-initial">
                  <div className="relative flex-1 sm:w-44">
                    <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      maxLength={80}
                      value={pesertaSearch}
                      aria-label="Cari peserta makrab"
                      onChange={(e) => setPesertaSearch(e.target.value)}
                      placeholder="Cari peserta..."
                      className="w-full pl-8 pr-7 py-1.5 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-xs text-[#0B1324] focus:bg-white focus:outline-none focus:border-[#38BDF8]"
                    />
                    {pesertaSearch && (
                      <button
                        type="button"
                        onClick={() => setPesertaSearch('')}
                        aria-label="Hapus pencarian"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {filteredMakrabList.length > 0 && (
                    <button
                      type="button"
                      onClick={handleCopyRekapMakrab}
                      className={`px-3 py-1.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer shrink-0 ${
                        copiedRekap
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD] hover:bg-[#0A1326] hover:text-[#7DD3FC]'
                      }`}
                    >
                      {copiedRekap ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedRekap ? 'Tersalin' : 'Salin WA'}</span>
                    </button>
                  )}
                </div>
              </div>

              {filteredMakrabList.length === 0 ? (
                <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
                  {makrabList.length === 0
                    ? 'Belum ada peserta Makrab.'
                    : 'Peserta tidak ditemukan.'}
                </div>
              ) : (
                <div className="divide-y divide-[#D3E1F0] border border-[#D3E1F0] rounded-2xl bg-white overflow-hidden">
                  {filteredMakrabList.map((p, idx) => {
                    const stMeta =
                      PAYMENT_STATUS_OPTIONS.find((opt) => opt.id === p.status) ||
                      PAYMENT_STATUS_OPTIONS[2];
                    return (
                      <div
                        key={p.id}
                        className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs hover:bg-[#F3F7FC]"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="text-[#64748B] font-mono w-6 tabular-nums">
                            {idx + 1}.
                          </span>
                          <span className="font-bold text-[#0B1324] truncate">{p.nama}</span>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <select
                            aria-label={`Status bayar ${p.nama}`}
                            disabled={busyId === p.id}
                            value={p.status}
                            onChange={(e) => handleUbahStatusPeserta(p, e.target.value)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold border cursor-pointer focus:outline-none disabled:opacity-60 ${stMeta.badgeCls}`}
                          >
                            {PAYMENT_STATUS_OPTIONS.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            onClick={() => handleHapusPeserta(p)}
                            aria-label={`Hapus ${p.nama}`}
                            className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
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
                className="bg-[#E8F0F8]/75 p-4 rounded-2xl border border-[#D3E1F0] grid grid-cols-1 sm:grid-cols-3 gap-2.5"
              >
                <input
                  type="text"
                  maxLength={MAX_NAMA_LEN}
                  value={menuNama}
                  aria-label="Nama menu konsumsi"
                  onChange={(e) => setMenuNama(e.target.value)}
                  placeholder="Nama menu / logistik *"
                  className="px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs sm:text-sm text-[#0B1324]"
                />
                <input
                  type="text"
                  maxLength={MAX_DIVISI_LEN}
                  value={menuDivisi}
                  aria-label="Divisi penanggung jawab"
                  onChange={(e) => setMenuDivisi(e.target.value)}
                  placeholder="Divisi / PJ"
                  className="px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs sm:text-sm text-[#0B1324]"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#0A1326] to-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Plus className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Tambah Menu</span>
                </button>
              </form>

              {konsumsiList.length === 0 ? (
                <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
                  Belum ada daftar konsumsi.
                </div>
              ) : (
                <div className="divide-y divide-[#D3E1F0] border border-[#D3E1F0] rounded-2xl bg-white overflow-hidden">
                  {konsumsiList.map((item) => (
                    <div
                      key={item.id}
                      className="px-4 py-3 flex items-center justify-between gap-2 text-xs hover:bg-[#F3F7FC]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Utensils className="w-4 h-4 text-[#0EA5E9] shrink-0" />
                        <span className="font-bold text-[#0B1324] truncate">{item.namamenu}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="px-2.5 py-0.5 rounded-lg bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] font-bold">
                          {item.divisi}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleHapusKonsumsi(item)}
                          aria-label={`Hapus menu ${item.namamenu}`}
                          className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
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
                className="bg-[#E8F0F8]/75 p-4 rounded-2xl border border-[#D3E1F0] grid grid-cols-1 sm:grid-cols-3 gap-2.5"
              >
                <input
                  type="text"
                  maxLength={MAX_POSISI_LEN}
                  value={koorPosisi}
                  aria-label="Posisi koordinator"
                  onChange={(e) => setKoorPosisi(e.target.value)}
                  placeholder="Divisi / Posisi (mis: Ketua Panitia) *"
                  className="px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs sm:text-sm text-[#0B1324]"
                />
                <input
                  type="text"
                  list="admin-makrab-mhs-list"
                  maxLength={MAX_NAMA_LEN}
                  value={koorNama}
                  aria-label="Nama koordinator"
                  onChange={(e) => setKoorNama(e.target.value)}
                  placeholder="Nama koordinator *"
                  className="px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs sm:text-sm text-[#0B1324]"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#0A1326] to-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Plus className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Tambah Panitia</span>
                </button>
              </form>

              {koordinatorList.length === 0 ? (
                <div className="p-8 bg-[#F3F7FC] border-2 border-dashed border-[#B8CCE0] rounded-2xl text-center text-xs text-[#64748B]">
                  Belum ada koordinator terdaftar.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {koordinatorList.map((item) => (
                    <div
                      key={item.id}
                      className="p-4 rounded-2xl bg-white border border-[#D3E1F0] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <span className="text-[10.5px] font-extrabold uppercase text-[#0369A1]">
                          {item.posisi}
                        </span>
                        <p className="font-extrabold text-sm text-[#0B1324] truncate mt-0.5">
                          {item.nama}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleHapusKoordinator(item)}
                        aria-label={`Hapus koordinator ${item.nama}`}
                        className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 4: INFO & STATUS MAKRAB */}
          {makrabSubTab === 'info' && (
            <form
              onSubmit={handleSimpanMakrabInfo}
              className="bg-[#E8F0F8]/75 p-5 rounded-2xl border border-[#D3E1F0] space-y-3.5"
            >
              <h3 className="font-extrabold text-[#0B1324] text-sm">
                Waktu, Lokasi & Status Makrab
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">
                    Status Makrab
                  </label>
                  <select
                    value={infoStatus}
                    onChange={(e) => setInfoStatus(e.target.value)}
                    className={`${inputCls} font-bold text-[#0369A1]`}
                  >
                    {STATUS_KEGIATAN_OPTIONS.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.id}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">
                    Waktu Pelaksanaan
                  </label>
                  <div className="relative">
                    <Calendar className="w-4 h-4 text-[#0EA5E9] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      maxLength={MAX_WAKTU_LEN}
                      value={infoWaktu}
                      onChange={(e) => setInfoWaktu(e.target.value)}
                      placeholder="Sabtu - Minggu, 14–15 Des"
                      className={`${inputCls} pl-9`}
                    />
                  </div>
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-bold text-[#334155] mb-1">
                    Lokasi / Link Google Maps
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      maxLength={MAX_LOKASI_LEN}
                      value={infoLokasi}
                      onChange={(e) => setInfoLokasi(e.target.value)}
                      placeholder="Villa Puncak atau https://maps.app.goo.gl/..."
                      className={inputCls}
                    />
                    {safeInfoLokasiUrl && (
                      <a
                        href={safeInfoLokasiUrl}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        aria-label="Buka tautan lokasi"
                        className="p-2.5 rounded-xl bg-white border border-[#B8CCE0] text-[#0369A1] hover:bg-[#0A1326] hover:text-[#7DD3FC] transition shrink-0"
                      >
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    )}
                  </div>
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
                  <Check className="w-4 h-4 text-[#38BDF8]" />
                )}
                <span>{saving ? 'Menyimpan...' : 'Simpan Info Makrab'}</span>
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