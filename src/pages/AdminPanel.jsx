import {
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowLeft,
  Award,
  Bell,
  BookOpen,
  CalendarDays,
  CalendarRange,
  CheckSquare,
  Clock,
  Copy,
  Eye,
  KeyRound,
  Megaphone,
  Presentation,
  RefreshCw,
  Search,
  Send,
  Settings,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
  Users,
  X,
  Plus,
} from 'lucide-react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { sendPortalNotification } from '../utils/notificationHelper';
import {
  PORTAL_EVENTS,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  normalizeEmail,
  onPortalEvent,
  readSecureStorageJson,
  readStorageJson,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  writeSecureStorageJson,
  writeStorageJson,
} from '../utils/portalUtils';

const AdminMakrab = lazy(() => import('../components/admin/AdminMakrab'));
const AdminAkademik = lazy(() => import('../components/admin/AdminAkademik'));
const AdminMahasiswa = lazy(() => import('../components/admin/AdminMahasiswa'));
const AdminFiturKelas = lazy(() => import('../components/admin/AdminFiturKelas'));
const AdminSeminar = lazy(() => import('../components/admin/AdminSeminar'));

const ADMIN_ROLES_CACHE_KEY = 'sifp013_admin_roles_cache_v2';
const BROADCAST_HISTORY_CACHE_KEY = 'sifp013_admin_broadcast_history_v2';
const BROADCAST_COOLDOWN_MS = 10000;
const VALID_TARGET_TABS = new Set(['beranda', 'jadwal', 'tugas', 'kegiatan', 'forum']);

const ROLE_OPTIONS = [
  {
    id: 'panitia',
    label: 'Panitia Kegiatan',
    badgeCls: 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/45',
  },
  {
    id: 'sekretaris',
    label: 'Sekretaris / PJ Akademik',
    badgeCls: 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]',
  },
  {
    id: 'bendahara',
    label: 'Bendahara Kas',
    badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
];

const NOTIF_CATEGORIES = [
  {
    id: 'jadwal',
    label: 'Info Jadwal',
    defaultTab: 'jadwal',
    badgeCls: 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]',
  },
  {
    id: 'tugas',
    label: 'Tugas Kuliah',
    defaultTab: 'tugas',
    badgeCls: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  {
    id: 'kegiatan',
    label: 'Kegiatan Kelas',
    defaultTab: 'kegiatan',
    badgeCls: 'bg-[#E8F0F8] text-[#0B1324] border-[#B8CCE0]',
  },
  {
    id: 'forum',
    label: 'Diskusi Forum',
    defaultTab: 'forum',
    badgeCls: 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/45',
  },
];

const QUICK_PRESETS = [
  {
    label: 'Pindah Ruang / Jam',
    category: 'jadwal',
    title: 'Perubahan Ruang & Jam Kuliah',
    message: 'Jadwal/ruang kuliah berubah. Cek tab Jadwal.',
  },
  {
    label: 'Dosen Berhalangan',
    category: 'jadwal',
    title: 'Perkuliahan Online / Diliburkan',
    message: 'Dosen berhalangan tatap muka. Cek status di tab Jadwal.',
  },
  {
    label: 'Reminder Deadline',
    category: 'tugas',
    title: 'Pengingat Batas Tugas',
    message: 'Kumpulkan tugas sebelum tenggat.',
  },
  {
    label: 'Info Kegiatan',
    category: 'kegiatan',
    title: 'Update Agenda Kelas',
    message: 'Cek info terbaru pada tab Kegiatan.',
  },
];

function sanitizeSingleLine(val, maxLen = 120) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: false });
}

function sanitizeMultiline(val, maxLen = 140) {
  return sanitizePlainText(val, { maxLen, preserveNewlines: true });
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

function normalizeRolesCachePayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rolesList = Array.isArray(raw.rolesList)
    ? raw.rolesList.map((r) => ({
        id: r?.id,
        user_email: normalizeEmail(r?.user_email),
        nim: sanitizeSingleLine(r?.nim, 40),
        nama: sanitizeSingleLine(r?.nama, 120),
        role: sanitizeSingleLine(r?.role, 40),
        kegiatan_id: r?.kegiatan_id ?? null,
        kegiatan: r?.kegiatan
          ? {
              id: r.kegiatan.id,
              nama: sanitizeSingleLine(r.kegiatan.nama, 120),
              status: sanitizeSingleLine(r.kegiatan.status, 40),
            }
          : null,
        created_at: r?.created_at || null,
      }))
    : [];

  const mahasiswaList = Array.isArray(raw.mahasiswaList)
    ? raw.mahasiswaList.map((m) => ({
        nim: sanitizeSingleLine(m?.nim, 40),
        nama: sanitizeSingleLine(m?.nama, 120),
        email: normalizeEmail(m?.email),
      }))
    : [];

  const kegiatanList = Array.isArray(raw.kegiatanList)
    ? raw.kegiatanList.map((k) => ({
        id: k?.id,
        nama: sanitizeSingleLine(k?.nama, 120),
        status: sanitizeSingleLine(k?.status, 40),
      }))
    : [];

  return { rolesList, mahasiswaList, kegiatanList };
}

// UU PDP: Enkripsi cache delegasi peran (berisi email & NIM)
function readRolesCache() {
  const parsed = readSecureStorageJson(ADMIN_ROLES_CACHE_KEY, null);
  return normalizeRolesCachePayload(parsed);
}

function writeRolesCache(payload) {
  const normalized = normalizeRolesCachePayload(payload);
  if (!normalized) return;
  writeSecureStorageJson(ADMIN_ROLES_CACHE_KEY, normalized);
}

function readBroadcastCache() {
  const parsed = readStorageJson(BROADCAST_HISTORY_CACHE_KEY, []);
  return Array.isArray(parsed) ? parsed : [];
}

function writeBroadcastCache(list) {
  if (!Array.isArray(list)) return;
  writeStorageJson(BROADCAST_HISTORY_CACHE_KEY, list.slice(0, 15));
}

function formatShortDate(dateStr) {
  if (!dateStr) return '-';
  const dt = new Date(dateStr);
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleString('id-ID', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function AdminSubViewSkeleton() {
  return (
    <div className="space-y-4 animate-pulse" aria-hidden="true">
      <div className="flex items-center justify-between pb-3 border-b border-[#D3E1F0]">
        <div className="h-6 w-48 rounded-lg bg-[#D3E1F0]" />
        <div className="h-8 w-24 rounded-xl bg-[#E8F0F8]" />
      </div>
      <div className="h-24 rounded-2xl bg-[#E8F0F8]/80" />
      <div className="space-y-2.5">
        {[1, 2, 3].map((n) => (
          <div key={n} className="h-14 rounded-xl bg-[#E8F0F8]/60" />
        ))}
      </div>
    </div>
  );
}

function BroadcastNotificationManager({
  isAdmin,
  canBroadcast,
  onBack,
  showAlert,
  showConfirm,
}) {
  const [category, setCategory] = useState('jadwal');
  const [targetTab, setTargetTab] = useState('jadwal');
  const [senderLabel, setSenderLabel] = useState(isAdmin ? 'Admin Kelas' : 'Pengurus Kelas');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const sendingRef = useRef(false);
  const lastBroadcastAtRef = useRef(0);
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  const [historyList, setHistoryList] = useState(() => readBroadcastCache());
  const [loadingHistory, setLoadingHistory] = useState(
    () => readBroadcastCache().length === 0 && isSupabaseConfigured
  );
  const [refreshingHistory, setRefreshingHistory] = useState(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchHistory = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const { data, error } = await supabase
        .from('portal_notifications')
        .select('id, category, sender_name, title, message, target_tab, read_by, created_at')
        .ilike('recipient_email', 'all')
        .order('created_at', { ascending: false })
        .limit(15);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      if (!error && Array.isArray(data)) {
        setHistoryList(data);
        writeBroadcastCache(data);
      }
    } catch {
      // Pertahankan riwayat cache saat gangguan jaringan
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoadingHistory(false);
      }
    }
  }, []);

  const handleRefreshHistory = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    if (!refreshRateLimiterRef.current.tryAcquire()) return;

    setRefreshingHistory(true);
    try {
      await fetchHistory();
    } finally {
      if (isMountedRef.current) setRefreshingHistory(false);
    }
  }, [fetchHistory]);

  useEffect(() => {
    fetchHistory();

    const debouncedHistory = createDebouncedFn(() => fetchHistory(), 350);

    const channel = isSupabaseConfigured
      ? supabase
          .channel(`admin-broadcast-sync-${Date.now()}`)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'portal_notifications' },
            debouncedHistory
          )
          .subscribe()
      : null;

    const handleStorageSync = (e) => {
      if (e.key === BROADCAST_HISTORY_CACHE_KEY && isMountedRef.current) {
        setHistoryList(readBroadcastCache());
      }
    };

    window.addEventListener('storage', handleStorageSync);
    return () => {
      debouncedHistory.cancel();
      window.removeEventListener('storage', handleStorageSync);
      if (channel) supabase.removeChannel(channel);
    };
  }, [fetchHistory]);

  const handleSelectCategory = (catId) => {
    setCategory(catId);
    const found = NOTIF_CATEGORIES.find((c) => c.id === catId);
    if (found) setTargetTab(found.defaultTab);
  };

  const handleApplyPreset = (preset) => {
    setCategory(preset.category);
    const found = NOTIF_CATEGORIES.find((c) => c.id === preset.category);
    if (found) setTargetTab(found.defaultTab);
    setTitle(preset.title);
    setMessage(preset.message);
  };

  const handleReuseBroadcast = (item) => {
    const validCat = NOTIF_CATEGORIES.some((c) => c.id === item.category)
      ? item.category
      : 'kegiatan';
    setCategory(validCat);
    setTargetTab(VALID_TARGET_TABS.has(item.target_tab) ? item.target_tab : validCat);
    if (item.sender_name) setSenderLabel(sanitizeSingleLine(item.sender_name, 40));
    setTitle(sanitizeSingleLine(item.title, 120));
    setMessage(sanitizeMultiline(item.message, 140));
    showAlert?.('Konten disalin ke form.', 'sukses');
  };

  const handleSendBroadcast = async (e) => {
    e.preventDefault();
    if (sendingRef.current || !isSupabaseConfigured) return;
    if (!canBroadcast) {
      showAlert?.('Akses ditolak.', 'error');
      return;
    }

    const cleanTitle = sanitizeSingleLine(title, 120);
    const cleanMessage = sanitizeMultiline(message, 140);
    const cleanSender = sanitizeSingleLine(senderLabel, 40) || 'Pengurus Kelas';
    const safeCategory = NOTIF_CATEGORIES.some((c) => c.id === category) ? category : 'jadwal';
    const safeTargetTab = VALID_TARGET_TABS.has(targetTab) ? targetTab : safeCategory;

    if (!cleanTitle) {
      showAlert?.('Judul wajib diisi.', 'error');
      return;
    }

    const elapsed = Date.now() - lastBroadcastAtRef.current;
    if (elapsed < BROADCAST_COOLDOWN_MS) {
      const waitSec = Math.ceil((BROADCAST_COOLDOWN_MS - elapsed) / 1000);
      showAlert?.(`Tunggu ${waitSec} detik sebelum kirim ulang.`, 'info');
      return;
    }

    sendingRef.current = true;
    setSending(true);
    try {
      const { data: authData } = await supabase.auth.getUser();
      const senderEmail = normalizeEmail(authData?.user?.email || '');
      if (!senderEmail) {
        showAlert?.('Sesi berakhir. Masuk ulang.', 'error');
        return;
      }

      if (isAdmin) {
        const authCheck = await verifyAuthorizedAdmin(supabase);
        if (!authCheck.authorized) {
          showAlert?.('Akses admin tidak terverifikasi.', 'error');
          return;
        }
      }

      const result = await sendPortalNotification({
        category: safeCategory,
        type: safeCategory === 'tugas' ? 'deadline' : safeCategory === 'jadwal' ? 'update' : 'event',
        recipientEmails: 'all',
        senderEmail,
        senderName: cleanSender,
        title: cleanTitle,
        message: cleanMessage,
        targetTab: safeTargetTab,
      });

      if (result && result.error) {
        throw result.error;
      }

      lastBroadcastAtRef.current = Date.now();
      if (isMountedRef.current) {
        setTitle('');
        setMessage('');
      }
      await fetchHistory();
      emitPortalEvent(PORTAL_EVENTS.NOTIFICATIONS_UPDATED || 'sifp013-notifications-updated', {
        action: 'broadcast',
      });
      window.dispatchEvent(new Event('sifp013-notifications-updated'));
      showAlert?.('Pengumuman terkirim.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal mengirim pengumuman.'), 'error');
    } finally {
      sendingRef.current = false;
      if (isMountedRef.current) setSending(false);
    }
  };

  const handleDeleteBroadcast = (item) => {
    if (!canBroadcast || !isSupabaseConfigured) return;
    showConfirm?.(
      `Hapus "${item.title}" dari riwayat broadcast?`,
      async () => {
        const prev = historyList;
        const next = prev.filter((n) => n.id !== item.id);
        setHistoryList(next);
        writeBroadcastCache(next);

        try {
          if (isAdmin) {
            const authCheck = await verifyAuthorizedAdmin(supabase);
            if (!authCheck.authorized) throw new Error('42501');
          }

          const { data: deletedRows, error } = await supabase
            .from('portal_notifications')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || new Error('42501');
          }

          emitPortalEvent(
            PORTAL_EVENTS.NOTIFICATIONS_UPDATED || 'sifp013-notifications-updated',
            { action: 'delete' }
          );
          window.dispatchEvent(new Event('sifp013-notifications-updated'));
          showAlert?.('Notifikasi dihapus.', 'sukses');
        } catch (err) {
          if (isMountedRef.current) {
            setHistoryList(prev);
            writeBroadcastCache(prev);
          }
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus notifikasi.'), 'error');
        }
      },
      {
        title: 'Hapus Broadcast?',
        variant: 'danger',
        targetLabel: item.title,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const activeCatMeta =
    NOTIF_CATEGORIES.find((c) => c.id === category) || NOTIF_CATEGORIES[0];

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#D3E1F0]">
        <div className="flex items-center gap-2 flex-wrap">
          <h3 className="text-base font-extrabold text-[#0B1324]">Broadcast Notifikasi</h3>
          <span className="text-xs font-extrabold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-2.5 py-0.5 rounded-full">
            Semua Akun
          </span>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="px-3.5 py-2 rounded-xl bg-[#E8F0F8] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] text-xs font-bold inline-flex items-center gap-1.5 transition-all duration-200 active:scale-[0.98] group cursor-pointer shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" />
          <span>Kembali</span>
        </button>
      </div>

      {/* Template Cepat */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#334155] inline-flex items-center gap-1 mr-1">
          <Sparkles className="w-3.5 h-3.5 text-[#0EA5E9]" />
          <span>Preset:</span>
        </span>
        {QUICK_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => handleApplyPreset(preset)}
            className="px-3 py-1.5 rounded-xl bg-[#F3F7FC] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] text-xs font-bold transition active:scale-[0.98] cursor-pointer"
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Form + Live Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        <form
          onSubmit={handleSendBroadcast}
          className="lg:col-span-3 p-4 bg-[#E8F0F8]/75 rounded-2xl border border-[#D3E1F0] space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold text-[#0B1324] mb-1">Kategori</label>
              <select
                value={category}
                aria-label="Kategori notifikasi"
                onChange={(e) => handleSelectCategory(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs font-bold text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
              >
                {NOTIF_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-[#0B1324] mb-1">Tab Tujuan</label>
              <select
                value={targetTab}
                aria-label="Tab tujuan notifikasi"
                onChange={(e) => setTargetTab(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs font-semibold text-[#334155] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
              >
                <option value="beranda">Beranda</option>
                <option value="jadwal">Jadwal</option>
                <option value="tugas">Tugas</option>
                <option value="kegiatan">Kegiatan</option>
                <option value="forum">Forum</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-[#0B1324] mb-1">Pengirim</label>
              <input
                type="text"
                maxLength={40}
                value={senderLabel}
                aria-label="Label pengirim"
                onChange={(e) => setSenderLabel(e.target.value)}
                placeholder="KM / Sekretaris"
                className="w-full px-3 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs font-semibold text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
              />
            </div>
          </div>

          <div>
            <div className="flex justify-between items-center mb-1">
              <label className="text-[11px] font-bold text-[#0B1324]">Judul *</label>
              <span className="text-[10px] text-[#64748B] tabular-nums">{title.length}/120</span>
            </div>
            <input
              type="text"
              maxLength={120}
              value={title}
              aria-label="Judul broadcast"
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Contoh: Kelas Pengganti PBO di V.402"
              className="w-full px-3.5 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs sm:text-sm font-bold text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
            />
          </div>

          <div>
            <div className="flex justify-between items-center mb-1">
              <label className="text-[11px] font-bold text-[#0B1324]">Keterangan (Opsional)</label>
              <span className="text-[10px] text-[#64748B] tabular-nums">{message.length}/140</span>
            </div>
            <textarea
              rows="2"
              maxLength={140}
              value={message}
              aria-label="Keterangan broadcast"
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Detail singkat..."
              className="w-full p-3 bg-white border border-[#B8CCE0] rounded-xl text-xs text-[#334155] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
            />
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={sending || !title.trim()}
              className="bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] disabled:opacity-60 text-[#7DD3FC] border border-[#38BDF8]/45 font-bold px-4 py-2.5 rounded-xl text-xs inline-flex items-center gap-1.5 transition active:scale-[0.98] cursor-pointer shadow-2xs"
            >
              <Send className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>{sending ? 'Mengirim...' : 'Kirim Broadcast'}</span>
            </button>
          </div>
        </form>

        {/* Pratinjau Lonceng */}
        <div className="lg:col-span-2 p-4 bg-[#F3F7FC] rounded-2xl border border-[#D3E1F0] flex flex-col justify-between space-y-3">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#334155] inline-flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 text-[#0EA5E9]" />
                <span>Pratinjau</span>
              </span>
              <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded bg-white border border-[#D3E1F0] text-[#0369A1]">
                Tab: {targetTab}
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F0F9FF] border border-[#BAE6FD] border-l-[3px] border-l-[#0EA5E9] shadow-2xs flex items-start gap-3">
              <span className="w-9 h-9 rounded-xl bg-[#0A1326] border border-[#38BDF8]/40 text-[#38BDF8] inline-flex items-center justify-center shrink-0 mt-0.5">
                <Megaphone className="w-4 h-4" />
              </span>

              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`inline-flex items-center text-[10px] font-extrabold px-2 py-0.5 rounded-md border ${activeCatMeta.badgeCls}`}
                    >
                      {activeCatMeta.label}
                    </span>
                    <span className="w-2 h-2 rounded-full bg-[#0EA5E9] shadow-[0_0_6px_#38BDF8]" />
                  </div>
                  <span className="text-[10px] text-[#64748B]">Baru saja</span>
                </div>

                <p className="text-[13px] font-extrabold text-[#0B1324] leading-snug break-words">
                  {title.trim() || 'Judul Pengumuman'}
                </p>

                {message.trim() && (
                  <p className="text-[11.5px] text-[#334155] line-clamp-2 bg-white px-2.5 py-1.5 rounded-lg border-l-2 border-l-[#38BDF8] border border-[#D3E1F0]">
                    {message.trim()}
                  </p>
                )}

                <div className="flex justify-end">
                  <span className="text-[10.5px] text-[#64748B]">
                    oleh{' '}
                    <strong className="font-semibold text-[#334155]">
                      {senderLabel.trim() || 'Pengurus Kelas'}
                    </strong>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Riwayat Pengumuman */}
      <div className="space-y-2.5 pt-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-extrabold text-[#0B1324] tabular-nums">
            Riwayat Broadcast ({historyList.length})
          </span>
          <button
            type="button"
            disabled={refreshingHistory}
            onClick={handleRefreshHistory}
            className="text-[11px] font-bold text-[#334155] hover:text-[#0B1324] bg-[#F3F7FC] hover:bg-[#E8F0F8] border border-[#D3E1F0] px-2.5 py-1 rounded-lg inline-flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${refreshingHistory ? 'animate-spin' : ''}`} />
            <span>Segarkan</span>
          </button>
        </div>

        {loadingHistory ? (
          <div className="space-y-2 animate-pulse" aria-hidden="true">
            {[1, 2].map((n) => (
              <div key={n} className="h-14 rounded-xl bg-[#E8F0F8]/70" />
            ))}
          </div>
        ) : historyList.length === 0 ? (
          <div className="p-6 text-center border-2 border-dashed border-[#B8CCE0] bg-[#F3F7FC] rounded-2xl text-xs text-[#64748B]">
            Belum ada riwayat broadcast.
          </div>
        ) : (
          <div className="divide-y divide-[#D3E1F0] border border-[#D3E1F0] rounded-2xl bg-white overflow-hidden">
            {historyList.map((item) => {
              const catMeta =
                NOTIF_CATEGORIES.find((c) => c.id === item.category) || NOTIF_CATEGORIES[0];
              const readCount = Array.isArray(item.read_by) ? item.read_by.length : 0;

              return (
                <div
                  key={item.id}
                  className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#F3F7FC]/80 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${catMeta.badgeCls}`}
                      >
                        {catMeta.label}
                      </span>
                      <span className="text-[11px] font-bold text-[#334155]">
                        {item.sender_name || 'Sistem'}
                      </span>
                      <span className="text-[11px] text-[#64748B] inline-flex items-center gap-1">
                        • <Clock className="w-3 h-3" /> {formatShortDate(item.created_at)}
                      </span>
                    </div>

                    <p className="text-xs sm:text-sm font-extrabold text-[#0B1324] truncate">
                      {item.title}
                    </p>
                    {item.message && (
                      <p className="text-xs text-[#334155] line-clamp-1">{item.message}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                    <span
                      title="Jumlah pembaca"
                      className="inline-flex items-center gap-1 text-[11px] font-bold bg-[#E8F0F8] text-[#0B1324] border border-[#D3E1F0] px-2.5 py-1 rounded-lg tabular-nums"
                    >
                      <Eye className="w-3.5 h-3.5 text-[#0EA5E9]" />
                      <span>{readCount}</span>
                    </span>

                    <button
                      type="button"
                      onClick={() => handleReuseBroadcast(item)}
                      title="Salin ke form"
                      aria-label="Salin konten broadcast ke form"
                      className="p-1.5 rounded-lg text-[#0369A1] hover:bg-[#F0F9FF] border border-transparent hover:border-[#BAE6FD] transition cursor-pointer"
                    >
                      <Copy className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeleteBroadcast(item)}
                      title="Hapus"
                      aria-label="Hapus broadcast"
                      className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition cursor-pointer"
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
    </div>
  );
}

function RoleDelegationManager({ isAdmin, onBack, showAlert, showConfirm }) {
  const [initialCache] = useState(() => readRolesCache());
  const [rolesList, setRolesList] = useState(() => initialCache?.rolesList || []);
  const [mahasiswaList, setMahasiswaList] = useState(() => initialCache?.mahasiswaList || []);
  const [kegiatanList, setKegiatanList] = useState(() => initialCache?.kegiatanList || []);
  const [selectedNim, setSelectedNim] = useState('');
  const [mhsPickerQuery, setMhsPickerQuery] = useState('');
  const [selectedRole, setSelectedRole] = useState('panitia');
  const [selectedKegiatanId, setSelectedKegiatanId] = useState(
    () => initialCache?.kegiatanList?.[0]?.id || ''
  );
  const [searchRole, setSearchRole] = useState('');
  const deferredSearchRole = useDeferredValue(searchRole);
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);
  const [saving, setSaving] = useState(false);

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const savingRef = useRef(false);
  const revokingRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchData = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

    try {
      const [rolesRes, mhsRes, kegRes] = await Promise.all([
        supabase
          .from('user_roles')
          .select('id, user_email, nim, nama, role, kegiatan_id, created_at, kegiatan ( id, nama, status )')
          .order('created_at', { ascending: false }),
        supabase.from('mahasiswa').select('nim, nama, email').order('nama', { ascending: true }),
        supabase.from('kegiatan').select('id, nama, status').order('nama', { ascending: true }),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const nextRoles = !rolesRes.error && Array.isArray(rolesRes.data) ? rolesRes.data : null;
      const nextMhs = !mhsRes.error && Array.isArray(mhsRes.data) ? mhsRes.data : null;
      const nextKeg = !kegRes.error && Array.isArray(kegRes.data) ? kegRes.data : null;

      if (nextRoles) setRolesList(nextRoles);
      if (nextMhs) setMahasiswaList(nextMhs);
      if (nextKeg) {
        setKegiatanList(nextKeg);
        setSelectedKegiatanId((prev) =>
          nextKeg.some((k) => k.id === prev) ? prev : nextKeg[0]?.id || ''
        );
      }

      if (nextRoles && nextMhs && nextKeg) {
        writeRolesCache({
          rolesList: nextRoles,
          mahasiswaList: nextMhs,
          kegiatanList: nextKeg,
        });
      }
    } catch {
      // Pertahankan cache terakhir saat koneksi bermasalah
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchData();

    const debouncedFetch = createDebouncedFn(fetchData, 350);

    const channel = isSupabaseConfigured
      ? supabase
          .channel(`admin-roles-sync-${Date.now()}`)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'user_roles' },
            debouncedFetch
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'kegiatan' },
            debouncedFetch
          )
          .subscribe()
      : null;

    const unsubAnggota = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, debouncedFetch);
    const unsubKegiatan = onPortalEvent(PORTAL_EVENTS.KEGIATAN_UPDATED, debouncedFetch);
    const handleStorageSync = (e) => {
      if (e.key === ADMIN_ROLES_CACHE_KEY && isMountedRef.current) {
        const synced = readRolesCache();
        if (synced) {
          setRolesList(synced.rolesList);
          setKegiatanList(synced.kegiatanList);
        }
      }
    };

    window.addEventListener('sifp013-roster-updated', debouncedFetch);
    window.addEventListener('storage', handleStorageSync);
    return () => {
      debouncedFetch.cancel();
      unsubAnggota();
      unsubKegiatan();
      window.removeEventListener('sifp013-roster-updated', debouncedFetch);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) supabase.removeChannel(channel);
    };
  }, [fetchData]);

  const internalMahasiswaList = useMemo(() => {
    const q = mhsPickerQuery.trim().toLowerCase();
    return mahasiswaList.filter((m) => {
      if (String(m.nim || '').trim().toUpperCase().startsWith('EXT-')) return false;
      if (!q) return true;
      return (
        (m.nama || '').toLowerCase().includes(q) ||
        String(m.nim || '').toLowerCase().includes(q)
      );
    });
  }, [mahasiswaList, mhsPickerQuery]);

  const filteredRolesList = useMemo(() => {
    const q = deferredSearchRole.trim().toLowerCase();
    if (!q) return rolesList;
    return rolesList.filter(
      (item) =>
        (item.nama || '').toLowerCase().includes(q) ||
        String(item.nim || '')
          .toLowerCase()
          .includes(q) ||
        (item.user_email || '').toLowerCase().includes(q) ||
        (item.role || '').toLowerCase().includes(q) ||
        (item.kegiatan?.nama || '').toLowerCase().includes(q)
    );
  }, [rolesList, deferredSearchRole]);

  const handleAssignRole = async (e) => {
    e.preventDefault();
    if (savingRef.current || !isSupabaseConfigured) return;
    if (!isAdmin) {
      showAlert?.('Akses ditolak.', 'error');
      return;
    }

    const mhs = mahasiswaList.find((m) => m.nim === selectedNim);
    if (!mhs) {
      showAlert?.('Pilih mahasiswa.', 'error');
      return;
    }
    if (!ROLE_OPTIONS.some((r) => r.id === selectedRole)) {
      showAlert?.('Peran tidak valid.', 'error');
      return;
    }

    const cleanNim = sanitizeSingleLine(mhs.nim, 40);
    const cleanNama = sanitizeSingleLine(mhs.nama, 120);
    const resolvedEmail = normalizeEmail(mhs.email || `${cleanNim}@sifp013.com`);
    const targetKegiatanId =
      selectedRole === 'panitia' ? selectedKegiatanId || null : null;

    const alreadyAssigned = rolesList.some(
      (r) =>
        normalizeEmail(r.user_email) === resolvedEmail &&
        r.role === selectedRole &&
        String(r.kegiatan_id || '') === String(targetKegiatanId || '')
    );
    if (alreadyAssigned) {
      showAlert?.('Peran sudah terdaftar.', 'error');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { data: insertedRows, error } = await supabase
        .from('user_roles')
        .insert([
          {
            user_email: resolvedEmail,
            nim: cleanNim,
            nama: cleanNama,
            role: selectedRole,
            kegiatan_id: targetKegiatanId,
          },
        ])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        if (error?.code === '23505') {
          showAlert?.('Peran sudah terdaftar.', 'error');
          return;
        }
        showAlert?.(formatSafeDbError(error, 'Gagal menambahkan peran.'), 'error');
        return;
      }

      if (isMountedRef.current) {
        setSelectedNim('');
        setMhsPickerQuery('');
      }
      await fetchData();
      emitPortalEvent(PORTAL_EVENTS.ROLES_UPDATED || 'sifp013-roles-updated', {
        action: 'assign',
        nim: cleanNim,
        role: selectedRole,
      });

      const roleLabel =
        selectedRole === 'panitia'
          ? kegiatanList.find((k) => k.id === targetKegiatanId)?.nama || 'Semua Kegiatan'
          : ROLE_OPTIONS.find((r) => r.id === selectedRole)?.label || selectedRole;
      showAlert?.(`${cleanNama} ditetapkan: ${roleLabel}.`, 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal menambahkan peran.'), 'error');
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSaving(false);
    }
  };

  const handleRevokeRole = (item) => {
    if (!isAdmin || revokingRef.current || !isSupabaseConfigured) return;
    const scopeLabel = item.kegiatan?.nama ? ` (${item.kegiatan.nama})` : '';
    showConfirm?.(
      `Cabut "${item.role}${scopeLabel}" dari ${item.nama || item.user_email}?`,
      async () => {
        if (revokingRef.current) return;
        revokingRef.current = true;
        try {
          const authCheck = await verifyAuthorizedAdmin(supabase);
          if (!authCheck.authorized) {
            showAlert?.('Akses admin tidak terverifikasi.', 'error');
            return;
          }

          const { data: deletedRows, error } = await supabase
            .from('user_roles')
            .delete()
            .eq('id', item.id)
            .select('id');

          if (error || !deletedRows || deletedRows.length === 0) {
            showAlert?.(formatSafeDbError(error, 'Gagal mencabut peran.'), 'error');
            return;
          }
          await fetchData();
          emitPortalEvent(PORTAL_EVENTS.ROLES_UPDATED || 'sifp013-roles-updated', {
            action: 'revoke',
            id: item.id,
          });
          showAlert?.(`Akses ${item.nama || item.user_email} dicabut.`, 'sukses');
        } catch (err) {
          showAlert?.(formatSafeDbError(err, 'Gagal mencabut peran.'), 'error');
        } finally {
          revokingRef.current = false;
        }
      },
      {
        title: 'Cabut Hak Akses?',
        variant: 'danger',
        targetLabel: `${item.nama || item.user_email} — ${item.role}${scopeLabel}`,
        confirmText: 'Cabut Akses',
        requireAck: false,
      }
    );
  };

  const roleScopeHint =
    selectedRole === 'sekretaris'
      ? 'Jadwal, Matkul & Tugas'
      : selectedRole === 'bendahara'
      ? 'Iuran & Transaksi Kas'
      : 'Kegiatan / Makrab';

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#D3E1F0]">
        <div className="flex items-center gap-2">
          <h3 className="text-base font-extrabold text-[#0B1324]">Delegasi Hak Akses</h3>
          <span className="text-xs font-extrabold bg-[#E8F0F8] text-[#0B1324] border border-[#D3E1F0] px-2.5 py-0.5 rounded-full tabular-nums">
            {rolesList.length} Aktif
          </span>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="px-3.5 py-2 rounded-xl bg-[#E8F0F8] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] text-xs font-bold inline-flex items-center gap-1.5 transition-all duration-200 active:scale-[0.98] group cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" />
          <span>Kembali</span>
        </button>
      </div>

      <form
        onSubmit={handleAssignRole}
        className="p-4 bg-[#E8F0F8]/75 rounded-2xl border border-[#D3E1F0] grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
      >
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="block text-xs font-bold text-[#0B1324]">Mahasiswa</label>
            <input
              type="text"
              maxLength={40}
              value={mhsPickerQuery}
              aria-label="Filter daftar mahasiswa"
              onChange={(e) => setMhsPickerQuery(e.target.value)}
              placeholder="Filter..."
              className="w-24 px-2 py-0.5 bg-white border border-[#B8CCE0] rounded-md text-[10.5px] text-[#0B1324] focus:outline-none focus:border-[#38BDF8]"
            />
          </div>
          <select
            value={selectedNim}
            aria-label="Pilih mahasiswa"
            onChange={(e) => setSelectedNim(e.target.value)}
            className="w-full px-3 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs font-semibold text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
          >
            <option value="">-- Pilih ({internalMahasiswaList.length}) --</option>
            {internalMahasiswaList.map((m) => (
              <option key={m.nim || m.nama} value={m.nim}>
                {m.nama} ({m.nim})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-bold text-[#0B1324] mb-1">Peran</label>
          <select
            value={selectedRole}
            aria-label="Pilih peran"
            onChange={(e) => setSelectedRole(e.target.value)}
            className="w-full px-3 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs font-bold text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
          >
            {ROLE_OPTIONS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </div>

        {selectedRole === 'panitia' ? (
          <div>
            <label className="block text-xs font-bold text-[#0B1324] mb-1">Kegiatan</label>
            <select
              value={selectedKegiatanId}
              aria-label="Pilih kegiatan panitia"
              onChange={(e) => setSelectedKegiatanId(e.target.value)}
              className="w-full px-3 py-2 bg-white border border-[#B8CCE0] rounded-xl text-xs font-bold text-[#334155] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
            >
              <option value="">Semua Kegiatan</option>
              {kegiatanList.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.nama} {k.status ? `(${k.status})` : ''}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="text-[11px] font-semibold text-[#334155] pb-2">{roleScopeHint}</div>
        )}

        <button
          type="submit"
          disabled={saving || !selectedNim}
          className="bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] text-[#7DD3FC] border border-[#38BDF8]/45 font-bold px-4 py-2 rounded-xl text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer h-[34px] transition-all active:scale-[0.98] disabled:opacity-60"
        >
          <Plus className="w-4 h-4 text-[#38BDF8]" />
          <span>{saving ? 'Menyimpan...' : 'Tambah'}</span>
        </button>
      </form>

      {rolesList.length > 3 && (
        <div className="relative">
          <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            maxLength={80}
            value={searchRole}
            aria-label="Cari delegasi peran"
            onChange={(e) => setSearchRole(e.target.value)}
            placeholder="Cari nama, NIM, kegiatan..."
            className="w-full pl-9 pr-8 py-2 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-xs text-[#0B1324] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
          />
          {searchRole && (
            <button
              type="button"
              onClick={() => setSearchRole('')}
              aria-label="Hapus pencarian"
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0B1324] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="space-y-2.5 animate-pulse" aria-hidden="true">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-12 rounded-xl bg-[#E8F0F8]/70" />
          ))}
        </div>
      ) : filteredRolesList.length === 0 ? (
        <div className="p-8 text-center border-2 border-dashed border-[#B8CCE0] bg-[#F3F7FC] rounded-2xl text-xs text-[#64748B]">
          {rolesList.length === 0 ? 'Belum ada delegasi peran.' : 'Data tidak ditemukan.'}
        </div>
      ) : (
        <div className="overflow-x-auto border border-[#D3E1F0] rounded-2xl bg-white">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#E8F0F8]/85 text-[#334155] uppercase border-b border-[#D3E1F0]">
              <tr>
                <th className="px-4 py-3">Mahasiswa</th>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3">Peran</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D3E1F0]">
              {filteredRolesList.map((item, idx) => {
                const roleMeta = ROLE_OPTIONS.find((r) => r.id === item.role);
                return (
                  <tr
                    key={item.id}
                    style={{ animationDelay: `${Math.min(idx, 8) * 25}ms` }}
                    className="animate-card-enter hover:bg-[#F3F7FC] transition-colors"
                  >
                    <td className="px-4 py-3 font-bold text-[#0B1324]">
                      {item.nama || '-'}{' '}
                      {item.nim && (
                        <span className="text-[#64748B] font-mono font-normal">({item.nim})</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[#334155]">{item.user_email}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2.5 py-0.5 rounded-full font-bold border ${
                            roleMeta?.badgeCls || 'bg-[#E8F0F8] text-[#334155] border-[#B8CCE0]'
                          }`}
                        >
                          {roleMeta?.label || item.role}
                        </span>
                        {item.role === 'panitia' && (
                          <span className="px-2.5 py-0.5 rounded-full font-bold bg-[#E8F0F8] text-[#0B1324] border border-[#D3E1F0]">
                            {item.kegiatan?.nama || 'Semua Kegiatan'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleRevokeRole(item)}
                        className="text-rose-600 hover:bg-rose-50 px-2.5 py-1 rounded-lg font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Cabut</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function AdminPanel({ isAdmin = false, userRoles = [], showAlert, showConfirm }) {
  const [activeView, setActiveView] = useState('menu');
  const [menuSearch, setMenuSearch] = useState('');

  const roleNames = useMemo(
    () => Array.from(new Set((Array.isArray(userRoles) ? userRoles : []).map((r) => r.role))),
    [userRoles]
  );

  const canBroadcast = useMemo(
    () => isAdmin || roleNames.includes('sekretaris') || roleNames.includes('panitia'),
    [isAdmin, roleNames]
  );

  const panitiaScopes = useMemo(
    () =>
      (Array.isArray(userRoles) ? userRoles : [])
        .filter((r) => r.role === 'panitia')
        .map((r) => r.kegiatan_nama || 'Semua Kegiatan'),
    [userRoles]
  );

  const allowedCards = useMemo(() => {
    const menuCards = [
      {
        id: 'notifikasi',
        title: 'Kirim Pengumuman',
        desc: 'Broadcast notifikasi kelas',
        icon: <Megaphone className="w-6 h-6" />,
        roles: ['sekretaris', 'panitia'],
      },
      {
        id: 'kegiatan',
        title: 'Kelola Kegiatan',
        desc:
          !isAdmin && panitiaScopes.length > 0
            ? panitiaScopes.join(', ')
            : 'Event & makrab',
        icon: <CalendarDays className="w-6 h-6" />,
        roles: ['panitia'],
      },
      {
        id: 'seminar',
        title: 'Seminar & Workshop',
        desc: 'Agenda beranda',
        icon: <Presentation className="w-6 h-6" />,
        roles: ['sekretaris', 'panitia'],
      },
      {
        id: 'tugas',
        title: 'Tugas & Deadline',
        desc: 'Tugas & link kumpul',
        icon: <CheckSquare className="w-6 h-6" />,
        roles: ['sekretaris'],
      },
      {
        id: 'matkul',
        title: 'Mata Kuliah',
        desc: 'Matkul & modul',
        icon: <BookOpen className="w-6 h-6" />,
        roles: ['sekretaris'],
      },
      {
        id: 'jadwal',
        title: 'Jadwal Kuliah',
        desc: 'Roster & status kelas',
        icon: <CalendarRange className="w-6 h-6" />,
        roles: ['sekretaris'],
      },
      {
        id: 'pengurus',
        title: 'Pengurus Kelas',
        desc: 'Struktur KM & pengurus',
        icon: <Award className="w-6 h-6" />,
        roles: [],
      },
      {
        id: 'fitur',
        title: 'Fitur & Pengumuman',
        desc: 'Sakelar modul & banner',
        icon: <Sliders className="w-6 h-6" />,
        roles: [],
      },
      {
        id: 'roles',
        title: 'Hak Akses & Panitia',
        desc: 'Delegasi peran',
        icon: <Shield className="w-6 h-6" />,
        roles: [],
      },
      {
        id: 'mhs',
        title: 'Data Mahasiswa',
        desc: 'Master anggota',
        icon: <Users className="w-6 h-6" />,
        roles: [],
      },
      {
        id: 'akun',
        title: 'Akun Login',
        desc: 'Reset sandi & unlink',
        icon: <KeyRound className="w-6 h-6" />,
        roles: [],
      },
      {
        id: 'settings',
        title: 'Pengaturan Kelas',
        desc: 'Semester aktif',
        icon: <Settings className="w-6 h-6" />,
        roles: [],
      },
    ];

    return isAdmin
      ? menuCards
      : menuCards.filter((card) => card.roles.some((r) => roleNames.includes(r)));
  }, [isAdmin, panitiaScopes, roleNames]);

  const filteredMenuCards = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    if (!q) return allowedCards;
    return allowedCards.filter(
      (c) => c.title.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q)
    );
  }, [allowedCards, menuSearch]);

  const safeActiveView = useMemo(() => {
    const allowedIds = allowedCards.map((c) => c.id);
    return activeView === 'menu' || allowedIds.includes(activeView) ? activeView : 'menu';
  }, [activeView, allowedCards]);

  const headerBadgeText = useMemo(
    () =>
      isAdmin
        ? 'ADMIN MODE'
        : (Array.isArray(userRoles) ? userRoles : [])
            .map((r) => (r.role === 'panitia' ? `PANITIA: ${r.kegiatan_nama || 'UMUM'}` : r.role))
            .join(' • '),
    [isAdmin, userRoles]
  );

  if (!isAdmin && allowedCards.length === 0) {
    return null;
  }

  return (
    <div className="card-elevated rounded-2xl overflow-hidden mb-6 animate-fade-in">
      <div className="bg-gradient-to-r from-[#060A14] via-[#0A1326] to-[#0E1E3D] hero-pattern px-5 sm:px-6 py-4 text-white flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b-2 border-[#38BDF8]">
        <h2 className="text-xl font-extrabold text-white">
          {isAdmin ? 'Dashboard Admin' : 'Panel Pengurus'}
        </h2>
        <span
          className={`${
            isAdmin
              ? 'bg-rose-600/90 border-rose-400/50 text-white'
              : 'bg-[#38BDF8]/20 border-[#38BDF8]/50 text-[#7DD3FC] uppercase'
          } px-3.5 py-1 rounded-full text-[11px] font-extrabold tracking-wide border shadow-2xs`}
        >
          {headerBadgeText}
        </span>
      </div>

      <div className="p-5 sm:p-6">
        {safeActiveView === 'menu' && (
          <div className="space-y-4">
            {allowedCards.length > 6 && (
              <div className="relative max-w-sm">
                <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  maxLength={60}
                  value={menuSearch}
                  aria-label="Cari modul admin"
                  onChange={(e) => setMenuSearch(e.target.value)}
                  placeholder="Cari modul..."
                  className="w-full pl-9 pr-8 py-2 bg-[#F3F7FC] focus:bg-white border border-[#D3E1F0] focus:border-[#38BDF8] rounded-xl text-xs font-medium text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/30 transition"
                />
                {menuSearch && (
                  <button
                    type="button"
                    onClick={() => setMenuSearch('')}
                    aria-label="Hapus pencarian"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0B1324] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            {filteredMenuCards.length === 0 ? (
              <div className="p-8 text-center border-2 border-dashed border-[#B8CCE0] bg-[#F3F7FC] rounded-2xl text-xs text-[#64748B]">
                Modul tidak ditemukan.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {filteredMenuCards.map((card, idx) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => setActiveView(card.id)}
                    style={{ animationDelay: `${Math.min(idx, 9) * 30}ms` }}
                    className="animate-card-enter flex items-center gap-4 p-4 bg-white border border-[#D3E1F0] rounded-2xl hover:shadow-md hover:border-[#38BDF8] hover:-translate-y-0.5 active:scale-[0.99] transition-all duration-200 text-left group cursor-pointer"
                  >
                    <div className="p-3 rounded-xl border border-[#D3E1F0] bg-[#E8F0F8] text-[#0EA5E9] group-hover:bg-[#0A1326] group-hover:text-[#7DD3FC] group-hover:border-[#38BDF8]/50 shrink-0 group-hover:scale-105 transition-all duration-200">
                      {card.icon}
                    </div>
                    <div className="min-w-0">
                      <span className="font-extrabold text-[#0B1324] group-hover:text-[#0369A1] transition-colors text-sm block truncate">
                        {card.title}
                      </span>
                      <span className="text-xs text-[#64748B] block truncate mt-0.5">
                        {card.desc}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {safeActiveView !== 'menu' && (
          <Suspense fallback={<AdminSubViewSkeleton />}>
            {safeActiveView === 'notifikasi' && (
              <BroadcastNotificationManager
                isAdmin={isAdmin}
                canBroadcast={canBroadcast}
                onBack={() => setActiveView('menu')}
                showAlert={showAlert}
                showConfirm={showConfirm}
              />
            )}

            {safeActiveView === 'kegiatan' && (
              <AdminMakrab
                isAdmin={isAdmin}
                userRoles={userRoles}
                onBack={() => setActiveView('menu')}
                showAlert={showAlert}
                showConfirm={showConfirm}
              />
            )}

            {safeActiveView === 'seminar' && (
              <AdminSeminar
                isAdmin={isAdmin}
                userRoles={userRoles}
                onBack={() => setActiveView('menu')}
                showAlert={showAlert}
                showConfirm={showConfirm}
              />
            )}

            {(safeActiveView === 'tugas' ||
              safeActiveView === 'pengurus' ||
              safeActiveView === 'fitur') && (
              <AdminFiturKelas
                key={safeActiveView}
                initialView={safeActiveView}
                isAdmin={isAdmin}
                userRoles={userRoles}
                onBack={() => setActiveView('menu')}
                showAlert={showAlert}
                showConfirm={showConfirm}
              />
            )}

            {(safeActiveView === 'matkul' || safeActiveView === 'jadwal') && (
              <AdminAkademik
                key={safeActiveView}
                initialView={safeActiveView}
                isAdmin={isAdmin}
                userRoles={userRoles}
                onBack={() => setActiveView('menu')}
                showAlert={showAlert}
                showConfirm={showConfirm}
              />
            )}

            {(safeActiveView === 'mhs' ||
              safeActiveView === 'akun' ||
              safeActiveView === 'settings') && (
              <AdminMahasiswa
                key={safeActiveView}
                initialView={safeActiveView}
                isAdmin={isAdmin}
                onBack={() => setActiveView('menu')}
                showAlert={showAlert}
                showConfirm={showConfirm}
              />
            )}

            {safeActiveView === 'roles' && isAdmin && (
              <RoleDelegationManager
                isAdmin={isAdmin}
                onBack={() => setActiveView('menu')}
                showAlert={showAlert}
                showConfirm={showConfirm}
              />
            )}
          </Suspense>
        )}
      </div>
    </div>
  );
}