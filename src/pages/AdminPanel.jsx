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
  ChevronRight,
  Clock,
  Copy,
  Eye,
  KeyRound,
  Loader2,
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
import { usePortalData } from '../context/PortalContext';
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
const STRICT_MODE_JOIN_DELAY_MS = 60;
const VALID_TARGET_TABS = new Set(['beranda', 'jadwal', 'tugas', 'kegiatan', 'forum']);

const ROLE_OPTIONS = [
  {
    id: 'panitia',
    label: 'Panitia Kegiatan',
    badgeCls: 'badge-indigo',
  },
  {
    id: 'sekretaris',
    label: 'Sekretaris / PJ Akademik',
    badgeCls: 'badge-warning',
  },
  {
    id: 'bendahara',
    label: 'Bendahara Kas',
    badgeCls: 'badge-success',
  },
];

const NOTIF_CATEGORIES = [
  {
    id: 'jadwal',
    label: 'Info Jadwal',
    defaultTab: 'jadwal',
    badgeCls: 'badge-indigo',
  },
  {
    id: 'tugas',
    label: 'Tugas Kuliah',
    defaultTab: 'tugas',
    badgeCls: 'badge-warning',
  },
  {
    id: 'kegiatan',
    label: 'Kegiatan Kelas',
    defaultTab: 'kegiatan',
    badgeCls: 'badge-success',
  },
  {
    id: 'forum',
    label: 'Diskusi Forum',
    defaultTab: 'forum',
    badgeCls: 'badge-royal',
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
    <div className="space-y-4" aria-hidden="true">
      <div className="flex items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
        <div className="h-6 w-48 rounded-lg skeleton-shimmer" />
        <div className="h-8 w-24 rounded-xl skeleton-shimmer" />
      </div>
      <div className="h-24 rounded-2xl skeleton-shimmer" />
      <div className="space-y-2.5">
        {[1, 2, 3].map((n) => (
          <div key={n} className="h-14 rounded-xl skeleton-shimmer" />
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
  const [deletingId, setDeletingId] = useState('');

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const sendingRef = useRef(false);
  const deletingRef = useRef(false);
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
    if (!isSupabaseConfigured || !canBroadcast) return;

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
  }, [canBroadcast]);

  const handleRefreshHistory = useCallback(async () => {
    if (!isSupabaseConfigured || !canBroadcast) return;
    if (!refreshRateLimiterRef.current.tryAcquire()) return;

    setRefreshingHistory(true);
    try {
      await fetchHistory();
    } finally {
      if (isMountedRef.current) setRefreshingHistory(false);
    }
  }, [canBroadcast, fetchHistory]);

  useEffect(() => {
    if (!canBroadcast) return undefined;

    fetchHistory();

    const debouncedHistory = createDebouncedFn(() => fetchHistory(), 350);

    let cancelled = false;
    let channel = null;
    const joinTimer = isSupabaseConfigured
      ? window.setTimeout(() => {
          if (cancelled || !isMountedRef.current) return;
          const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          channel = supabase
            .channel(`admin-broadcast-sync-${uid}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'portal_notifications' },
              debouncedHistory
            )
            .subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    const handleStorageSync = (e) => {
      if (e.key === BROADCAST_HISTORY_CACHE_KEY && isMountedRef.current) {
        setHistoryList(readBroadcastCache());
      }
    };

    window.addEventListener('storage', handleStorageSync);
    return () => {
      cancelled = true;
      if (joinTimer) window.clearTimeout(joinTimer);
      debouncedHistory.cancel();
      window.removeEventListener('storage', handleStorageSync);
      if (channel) supabase.removeChannel(channel);
    };
  }, [canBroadcast, fetchHistory]);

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
    showAlert?.('Disalin ke form.', 'sukses');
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
      showAlert?.(`Tunggu ${waitSec} detik.`, 'warning');
      return;
    }

    sendingRef.current = true;
    setSending(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase, {
        allowPengurus: true,
        allowPanitia: true,
      });
      if (!authCheck.authorized || !authCheck.email) {
        showAlert?.('Akses tidak terverifikasi.', 'error');
        return;
      }

      const result = await sendPortalNotification({
        category: safeCategory,
        type: safeCategory === 'tugas' ? 'deadline' : safeCategory === 'jadwal' ? 'update' : 'event',
        recipientEmails: 'all',
        senderEmail: authCheck.email,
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
      showAlert?.('Broadcast terkirim.', 'sukses');
    } catch (err) {
      showAlert?.(formatSafeDbError(err, 'Gagal mengirim broadcast.'), 'error');
    } finally {
      sendingRef.current = false;
      if (isMountedRef.current) setSending(false);
    }
  };

  const handleDeleteBroadcast = (item) => {
    if (!canBroadcast || !isSupabaseConfigured || deletingRef.current) return;
    showConfirm?.(
      `Hapus "${item.title}" dari riwayat broadcast?`,
      async () => {
        if (deletingRef.current) return;
        deletingRef.current = true;
        setDeletingId(String(item.id));

        const prev = historyList;
        const next = prev.filter((n) => n.id !== item.id);
        setHistoryList(next);
        writeBroadcastCache(next);

        try {
          const authCheck = await verifyAuthorizedAdmin(supabase, {
            allowPengurus: true,
            allowPanitia: true,
          });
          if (!authCheck.authorized) throw new Error('42501');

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
          showAlert?.('Broadcast dihapus.', 'sukses');
        } catch (err) {
          if (isMountedRef.current) {
            setHistoryList(prev);
            writeBroadcastCache(prev);
          }
          showAlert?.(formatSafeDbError(err, 'Gagal menghapus broadcast.'), 'error');
        } finally {
          deletingRef.current = false;
          if (isMountedRef.current) setDeletingId('');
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
      <div className="flex items-center justify-between gap-3 pb-3.5 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h3 className="text-base font-extrabold text-[var(--text-primary)]">
            Broadcast Notifikasi
          </h3>
          <span className="badge-royal text-[11px] font-bold px-2.5 py-0.5 rounded-full">
            Semua Akun
          </span>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="btn-ghost px-3.5 py-2 text-xs group shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" />
          <span>Kembali</span>
        </button>
      </div>

      {/* Template Cepat */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--text-muted)] inline-flex items-center gap-1 mr-0.5">
          <Sparkles className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
          <span>Preset</span>
        </span>
        {QUICK_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => handleApplyPreset(preset)}
            className="btn-ghost px-3 py-1.5 text-xs"
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Form + Live Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        <form
          onSubmit={handleSendBroadcast}
          className="lg:col-span-3 surface-subcard p-4 sm:p-5 rounded-2xl space-y-3.5"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                Kategori
              </label>
              <select
                value={category}
                aria-label="Kategori notifikasi"
                onChange={(e) => handleSelectCategory(e.target.value)}
                className="w-full px-3 py-2 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
              >
                {NOTIF_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                Tab Tujuan
              </label>
              <select
                value={targetTab}
                aria-label="Tab tujuan notifikasi"
                onChange={(e) => setTargetTab(e.target.value)}
                className="w-full px-3 py-2 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
              >
                <option value="beranda">Beranda</option>
                <option value="jadwal">Jadwal</option>
                <option value="tugas">Tugas</option>
                <option value="kegiatan">Kegiatan</option>
                <option value="forum">Forum</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-[var(--text-secondary)] mb-1">
                Pengirim
              </label>
              <input
                type="text"
                maxLength={40}
                value={senderLabel}
                aria-label="Label pengirim"
                onChange={(e) => setSenderLabel(e.target.value)}
                placeholder="KM / Sekretaris"
                className="w-full px-3 py-2 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
              />
            </div>
          </div>

          <div>
            <div className="flex justify-between items-center mb-1">
              <label className="text-[11px] font-bold text-[var(--text-secondary)]">Judul *</label>
              <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                {title.length}/120
              </span>
            </div>
            <input
              type="text"
              maxLength={120}
              value={title}
              aria-label="Judul broadcast"
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Contoh: Kelas Pengganti PBO di V.402"
              className="w-full px-3.5 py-2 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs sm:text-sm font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
            />
          </div>

          <div>
            <div className="flex justify-between items-center mb-1">
              <label className="text-[11px] font-bold text-[var(--text-secondary)]">
                Keterangan (Opsional)
              </label>
              <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                {message.length}/140
              </span>
            </div>
            <textarea
              rows="2"
              maxLength={140}
              value={message}
              aria-label="Keterangan broadcast"
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Detail singkat..."
              className="w-full p-3 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
            />
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={sending || !title.trim()}
              className="btn-primary px-4 py-2.5 text-xs"
            >
              {sending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>{sending ? 'Mengirim...' : 'Kirim Broadcast'}</span>
            </button>
          </div>
        </form>

        {/* Pratinjau Lonceng */}
        <div className="lg:col-span-2 surface-subcard p-4 sm:p-5 rounded-2xl flex flex-col justify-between space-y-3">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--text-muted)] inline-flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                <span>Pratinjau</span>
              </span>
              <span className="badge-indigo text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full">
                Tab: {targetTab}
              </span>
            </div>

            <div className="surface-card p-3.5 rounded-xl border-l-[3px] border-l-[var(--accent-royal)] flex items-start gap-3">
              <span className="w-9 h-9 rounded-xl badge-info inline-flex items-center justify-center shrink-0 mt-0.5">
                <Megaphone className="w-4 h-4" />
              </span>

              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`inline-flex items-center text-[10px] font-extrabold px-2 py-0.5 rounded-full ${activeCatMeta.badgeCls}`}
                    >
                      {activeCatMeta.label}
                    </span>
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-royal)]" />
                  </div>
                  <span className="text-[10px] text-[var(--text-muted)]">Baru saja</span>
                </div>

                <p className="text-[13px] font-extrabold text-[var(--text-primary)] leading-snug break-words">
                  {title.trim() || 'Judul Pengumuman'}
                </p>

                {message.trim() && (
                  <p className="text-[11.5px] text-[var(--text-secondary)] line-clamp-2 bg-[var(--bg-subtle)] px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)]">
                    {message.trim()}
                  </p>
                )}

                <div className="flex justify-end">
                  <span className="text-[10.5px] text-[var(--text-muted)]">
                    oleh{' '}
                    <strong className="font-semibold text-[var(--text-secondary)]">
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
      <div className="space-y-3 pt-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-extrabold text-[var(--text-primary)] tabular-nums">
            Riwayat Broadcast ({historyList.length})
          </span>
          <button
            type="button"
            disabled={refreshingHistory}
            onClick={handleRefreshHistory}
            className="btn-ghost text-[11px] px-2.5 py-1.5"
          >
            <RefreshCw
              className={`w-3 h-3 ${
                refreshingHistory ? 'animate-spin text-[var(--accent-royal)]' : ''
              }`}
            />
            <span>Segarkan</span>
          </button>
        </div>

        {loadingHistory ? (
          <div className="space-y-2" aria-hidden="true">
            {[1, 2].map((n) => (
              <div key={n} className="h-14 rounded-xl skeleton-shimmer" />
            ))}
          </div>
        ) : historyList.length === 0 ? (
          <div className="surface-subcard p-6 text-center border-dashed border-[var(--border-strong)] rounded-2xl text-xs text-[var(--text-muted)]">
            Belum ada riwayat broadcast.
          </div>
        ) : (
          <div className="surface-subcard divide-y divide-[var(--border-subtle)] rounded-2xl overflow-hidden">
            {historyList.map((item) => {
              const catMeta =
                NOTIF_CATEGORIES.find((c) => c.id === item.category) || NOTIF_CATEGORIES[0];
              const readCount = Array.isArray(item.read_by) ? item.read_by.length : 0;
              const isDeleting = deletingId === String(item.id);

              return (
                <div
                  key={item.id}
                  className="bg-[var(--bg-surface)] p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[var(--bg-subtle)] transition-colors duration-200"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${catMeta.badgeCls}`}
                      >
                        {catMeta.label}
                      </span>
                      <span className="text-[11px] font-bold text-[var(--text-secondary)]">
                        {item.sender_name || 'Sistem'}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] inline-flex items-center gap-1 tabular-nums">
                        • <Clock className="w-3 h-3" /> {formatShortDate(item.created_at)}
                      </span>
                    </div>

                    <p className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
                      {item.title}
                    </p>
                    {item.message && (
                      <p className="text-xs text-[var(--text-secondary)] line-clamp-1">
                        {item.message}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                    <span
                      title="Jumlah pembaca"
                      className="inline-flex items-center gap-1 text-[11px] font-bold bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-subtle)] px-2.5 py-1 rounded-lg tabular-nums"
                    >
                      <Eye className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>{readCount}</span>
                    </span>

                    <button
                      type="button"
                      onClick={() => handleReuseBroadcast(item)}
                      title="Salin ke form"
                      aria-label="Salin konten broadcast ke form"
                      className="w-8 h-8 rounded-full text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
                    >
                      <Copy className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => handleDeleteBroadcast(item)}
                      title="Hapus"
                      aria-label="Hapus broadcast"
                      className="w-8 h-8 rounded-full text-[#E11D48] dark:text-[#FB7185] hover:bg-rose-500/12 flex items-center justify-center transition-colors duration-200 active:scale-95 disabled:opacity-50 cursor-pointer"
                    >
                      {isDeleting ? (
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
  const [revokingId, setRevokingId] = useState('');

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
    if (!isSupabaseConfigured || !isAdmin) return;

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
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return undefined;

    fetchData();

    const debouncedFetch = createDebouncedFn(fetchData, 350);

    let cancelled = false;
    let channel = null;
    const joinTimer = isSupabaseConfigured
      ? window.setTimeout(() => {
          if (cancelled || !isMountedRef.current) return;
          const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          channel = supabase
            .channel(`admin-roles-sync-${uid}`)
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
            .subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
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
      cancelled = true;
      if (joinTimer) window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      unsubAnggota();
      unsubKegiatan();
      window.removeEventListener('sifp013-roster-updated', debouncedFetch);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) supabase.removeChannel(channel);
    };
  }, [isAdmin, fetchData]);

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
      showAlert?.('Peran sudah terdaftar.', 'warning');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized || !authCheck.isSuperAdmin) {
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
          showAlert?.('Peran sudah terdaftar.', 'warning');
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
        setRevokingId(String(item.id));
        try {
          const authCheck = await verifyAuthorizedAdmin(supabase);
          if (!authCheck.authorized || !authCheck.isSuperAdmin) {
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
          if (isMountedRef.current) setRevokingId('');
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
      <div className="flex items-center justify-between gap-3 pb-3.5 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2.5">
          <h3 className="text-base font-extrabold text-[var(--text-primary)]">
            Delegasi Hak Akses
          </h3>
          <span className="badge-success text-[11px] font-bold px-2.5 py-0.5 rounded-full tabular-nums">
            {rolesList.length} Aktif
          </span>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="btn-ghost px-3.5 py-2 text-xs group"
        >
          <ArrowLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" />
          <span>Kembali</span>
        </button>
      </div>

      <form
        onSubmit={handleAssignRole}
        className="surface-subcard p-4 sm:p-5 rounded-2xl grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
      >
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="block text-xs font-bold text-[var(--text-secondary)]">
              Mahasiswa
            </label>
            <input
              type="text"
              maxLength={40}
              value={mhsPickerQuery}
              aria-label="Filter daftar mahasiswa"
              onChange={(e) => setMhsPickerQuery(e.target.value)}
              placeholder="Filter..."
              className="w-24 px-2 py-0.5 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-lg text-[10.5px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-royal)] transition-colors duration-200"
            />
          </div>
          <select
            value={selectedNim}
            aria-label="Pilih mahasiswa"
            onChange={(e) => setSelectedNim(e.target.value)}
            className="w-full px-3 py-2 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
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
          <label className="block text-xs font-bold text-[var(--text-secondary)] mb-1">
            Peran
          </label>
          <select
            value={selectedRole}
            aria-label="Pilih peran"
            onChange={(e) => setSelectedRole(e.target.value)}
            className="w-full px-3 py-2 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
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
            <label className="block text-xs font-bold text-[var(--text-secondary)] mb-1">
              Kegiatan
            </label>
            <select
              value={selectedKegiatanId}
              aria-label="Pilih kegiatan panitia"
              onChange={(e) => setSelectedKegiatanId(e.target.value)}
              className="w-full px-3 py-2 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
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
          <div className="text-[11px] font-semibold text-[var(--text-muted)] pb-2.5">
            Cakupan: <span className="text-[var(--text-primary)]">{roleScopeHint}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={saving || !selectedNim}
          className="btn-success px-4 py-2 text-xs h-[36px]"
        >
          {saving ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Plus className="w-4 h-4" />
          )}
          <span>{saving ? 'Menyimpan...' : 'Tambah'}</span>
        </button>
      </form>

      {rolesList.length > 3 && (
        <div className="relative max-w-sm">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            maxLength={80}
            value={searchRole}
            aria-label="Cari delegasi peran"
            onChange={(e) => setSearchRole(e.target.value)}
            placeholder="Cari nama, NIM, kegiatan..."
            className="w-full pl-9 pr-8 py-2 bg-[var(--bg-subtle)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:bg-[var(--bg-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
          />
          {searchRole && (
            <button
              type="button"
              onClick={() => setSearchRole('')}
              aria-label="Hapus pencarian"
              className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 transition-colors duration-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="space-y-2.5" aria-hidden="true">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-12 rounded-xl skeleton-shimmer" />
          ))}
        </div>
      ) : filteredRolesList.length === 0 ? (
        <div className="surface-subcard p-8 text-center border-dashed border-[var(--border-strong)] rounded-2xl text-xs text-[var(--text-muted)]">
          {rolesList.length === 0 ? 'Belum ada delegasi peran.' : 'Data tidak ditemukan.'}
        </div>
      ) : (
        <div className="surface-subcard overflow-x-auto rounded-2xl">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)] uppercase border-b border-[var(--border-subtle)]">
              <tr>
                <th className="px-4 py-3 font-extrabold">Mahasiswa</th>
                <th className="px-4 py-3 font-extrabold">Email</th>
                <th className="px-4 py-3 font-extrabold">Peran</th>
                <th className="px-4 py-3 text-right font-extrabold">Aksi</th>
              </tr>
            </thead>
            <tbody className="bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
              {filteredRolesList.map((item, idx) => {
                const roleMeta = ROLE_OPTIONS.find((r) => r.id === item.role);
                const isRevoking = revokingId === String(item.id);
                return (
                  <tr
                    key={item.id}
                    style={{ animationDelay: `${Math.min(idx, 8) * 25}ms` }}
                    className="animate-card-enter hover:bg-[var(--bg-subtle)] transition-colors duration-200"
                  >
                    <td className="px-4 py-3 font-bold text-[var(--text-primary)]">
                      {item.nama || '-'}{' '}
                      {item.nim && (
                        <span className="text-[var(--text-muted)] font-mono font-normal">
                          ({item.nim})
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">{item.user_email}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2.5 py-0.5 rounded-full font-bold ${
                            roleMeta?.badgeCls ||
                            'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)]'
                          }`}
                        >
                          {roleMeta?.label || item.role}
                        </span>
                        {item.role === 'panitia' && (
                          <span className="badge-indigo px-2.5 py-0.5 rounded-full font-semibold">
                            {item.kegiatan?.nama || 'Semua Kegiatan'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        disabled={isRevoking}
                        onClick={() => handleRevokeRole(item)}
                        className="badge-danger hover:opacity-90 active:scale-95 px-2.5 py-1 rounded-lg font-bold inline-flex items-center gap-1 cursor-pointer transition-all duration-200 disabled:opacity-50"
                      >
                        {isRevoking ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        <span>{isRevoking ? 'Mencabut...' : 'Cabut'}</span>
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

function AdminPanelContent({ isAdmin = false, userRoles = [], showAlert, showConfirm }) {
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
        icon: <Megaphone className="w-5 h-5" />,
        roles: ['sekretaris', 'panitia'],
      },
      {
        id: 'kegiatan',
        title: 'Kelola Kegiatan',
        desc:
          !isAdmin && panitiaScopes.length > 0
            ? panitiaScopes.join(', ')
            : 'Event & makrab',
        icon: <CalendarDays className="w-5 h-5" />,
        roles: ['panitia'],
      },
      {
        id: 'seminar',
        title: 'Seminar & Workshop',
        desc: 'Agenda beranda',
        icon: <Presentation className="w-5 h-5" />,
        roles: ['sekretaris', 'panitia'],
      },
      {
        id: 'tugas',
        title: 'Tugas & Deadline',
        desc: 'Tugas & link kumpul',
        icon: <CheckSquare className="w-5 h-5" />,
        roles: ['sekretaris'],
      },
      {
        id: 'matkul',
        title: 'Mata Kuliah',
        desc: 'Matkul & modul',
        icon: <BookOpen className="w-5 h-5" />,
        roles: ['sekretaris'],
      },
      {
        id: 'jadwal',
        title: 'Jadwal Kuliah',
        desc: 'Roster & status kelas',
        icon: <CalendarRange className="w-5 h-5" />,
        roles: ['sekretaris'],
      },
      {
        id: 'pengurus',
        title: 'Pengurus Kelas',
        desc: 'Struktur KM & pengurus',
        icon: <Award className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'fitur',
        title: 'Fitur & Pengumuman',
        desc: 'Sakelar modul & banner',
        icon: <Sliders className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'roles',
        title: 'Hak Akses & Panitia',
        desc: 'Delegasi peran',
        icon: <Shield className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'mhs',
        title: 'Data Mahasiswa',
        desc: 'Master anggota',
        icon: <Users className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'akun',
        title: 'Akun Login',
        desc: 'Reset sandi & unlink',
        icon: <KeyRound className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'settings',
        title: 'Pengaturan Kelas',
        desc: 'Semester aktif',
        icon: <Settings className="w-5 h-5" />,
        roles: [],
      },
    ];

    return isAdmin
      ? menuCards
      : menuCards.filter((card) => card.roles.some((r) => roleNames.includes(r)));
  }, [isAdmin, panitiaScopes, roleNames]);

  const allowedCardIds = useMemo(() => new Set(allowedCards.map((c) => c.id)), [allowedCards]);

  const handleSelectView = useCallback(
    (viewId) => {
      if (viewId === 'menu' || allowedCardIds.has(viewId)) {
        setActiveView(viewId);
      } else {
        setActiveView('menu');
      }
    },
    [allowedCardIds]
  );

  const filteredMenuCards = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    if (!q) return allowedCards;
    return allowedCards.filter(
      (c) => c.title.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q)
    );
  }, [allowedCards, menuSearch]);

  const safeActiveView =
    activeView === 'menu' || allowedCardIds.has(activeView) ? activeView : 'menu';

  const headerBadgeText = useMemo(
    () =>
      isAdmin
        ? 'ADMIN'
        : (Array.isArray(userRoles) ? userRoles : [])
            .map((r) => (r.role === 'panitia' ? `PANITIA: ${r.kegiatan_nama || 'UMUM'}` : r.role))
            .join(' • '),
    [isAdmin, userRoles]
  );

  if (!isAdmin && allowedCards.length === 0) {
    return null;
  }

  return (
    <div className="surface-card rounded-2xl overflow-hidden mb-6 animate-fade-in">
      {/* Garis Aksen Semantik Tipis */}
      <div
        aria-hidden="true"
        className={`h-[2.5px] w-full bg-gradient-to-r ${
          isAdmin
            ? 'from-[#E11D48] via-[#3B82F6] to-[#38BDF8]'
            : 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]'
        }`}
      />

      {/* Header Minimalis Adaptif */}
      <div className="px-5 sm:px-6 py-4 border-b border-[var(--border-subtle)] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] tracking-tight">
            {isAdmin ? 'Dashboard Admin' : 'Panel Pengurus'}
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Kelola modul, peran &amp; siaran kelas
          </p>
        </div>
        <span
          className={`${
            isAdmin ? 'badge-danger' : 'badge-indigo uppercase'
          } px-3 py-1 rounded-full text-[11px] font-extrabold tracking-wide`}
        >
          {headerBadgeText}
        </span>
      </div>

      <div className="p-5 sm:p-6">
        {safeActiveView === 'menu' && (
          <div className="space-y-4">
            {allowedCards.length > 6 && (
              <div className="relative max-w-sm">
                <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  maxLength={60}
                  value={menuSearch}
                  aria-label="Cari modul admin"
                  onChange={(e) => setMenuSearch(e.target.value)}
                  placeholder="Cari modul..."
                  className="w-full pl-9 pr-8 py-2 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                />
                {menuSearch && (
                  <button
                    type="button"
                    onClick={() => setMenuSearch('')}
                    aria-label="Hapus pencarian"
                    className="w-6 h-6 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 transition-colors duration-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            {filteredMenuCards.length === 0 ? (
              <div className="surface-subcard p-8 text-center border-dashed border-[var(--border-strong)] rounded-2xl text-xs text-[var(--text-muted)]">
                Modul tidak ditemukan.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {filteredMenuCards.map((card, idx) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => handleSelectView(card.id)}
                    style={{ animationDelay: `${Math.min(idx, 9) * 28}ms` }}
                    className="surface-subcard animate-card-enter flex items-center justify-between gap-3 p-4 rounded-2xl hover:border-[var(--accent-royal-border)] hover:-translate-y-0.5 hover:shadow-xs active:scale-[0.98] transition-all duration-200 text-left group cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-11 h-11 rounded-xl badge-info flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform duration-200">
                        {card.icon}
                      </div>
                      <div className="min-w-0">
                        <span className="font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-200 text-sm block truncate">
                          {card.title}
                        </span>
                        <span className="text-xs text-[var(--text-muted)] block truncate mt-0.5">
                          {card.desc}
                        </span>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5 transition-all duration-200 shrink-0" />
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
                onBack={() => handleSelectView('menu')}
                showAlert={showAlert}
                showConfirm={showConfirm}
              />
            )}

            {safeActiveView === 'kegiatan' && (
              <AdminMakrab
                isAdmin={isAdmin}
                userRoles={userRoles}
                onBack={() => handleSelectView('menu')}
                showAlert={showAlert}
                showConfirm={showConfirm}
              />
            )}

            {safeActiveView === 'seminar' && (
              <AdminSeminar
                isAdmin={isAdmin}
                userRoles={userRoles}
                onBack={() => handleSelectView('menu')}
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
                onBack={() => handleSelectView('menu')}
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
                onBack={() => handleSelectView('menu')}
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
                onBack={() => handleSelectView('menu')}
                showAlert={showAlert}
                showConfirm={showConfirm}
              />
            )}

            {safeActiveView === 'roles' && isAdmin && (
              <RoleDelegationManager
                isAdmin={isAdmin}
                onBack={() => handleSelectView('menu')}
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

/**
 * Gerbang Proteksi Berlapis (Zero Data Leak Guard):
 * Tidak me-mount AdminPanelContent atau sub-modulnya sebelum sesi & role terverifikasi ke server.
 */
export default function AdminPanel({
  adminAccess = null,
  userEmail = null,
  userId = null,
  isAdmin = false,
  userRoles = [],
  showAlert,
  showConfirm,
}) {
  const portalCtx = usePortalData();
  const navigateToRoute = portalCtx?.navigateToRoute;

  const hasLocalRole =
    Boolean(isAdmin) ||
    Boolean(adminAccess?.hasAdminAccess) ||
    (Array.isArray(userRoles) && userRoles.length > 0);
  const cleanEmail = normalizeEmail(userEmail || '');
  const isAuthPresent = Boolean(cleanEmail || userId);
  const isAccessLoading = Boolean(adminAccess?.loading);
  const verifyIdentityKey = `${userId || ''}:${cleanEmail}:${isAdmin ? '1' : '0'}:${
    Array.isArray(userRoles) ? userRoles.length : 0
  }`;

  const [guardState, setGuardState] = useState({
    key: '',
    status: 'pending', // 'pending' | 'authorized' | 'denied'
    isSuperAdmin: false,
  });

  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;
    if (!isAuthPresent || isAccessLoading || !hasLocalRole) return undefined;

    let cancelled = false;

    verifyAuthorizedAdmin(supabase, {
      allowPengurus: true,
      allowPanitia: true,
      allowBendahara: true,
    })
      .then((res) => {
        if (cancelled) return;
        if (res?.authorized) {
          setGuardState({
            key: verifyIdentityKey,
            status: 'authorized',
            isSuperAdmin: Boolean(res.isSuperAdmin),
          });
        } else {
          setGuardState({
            key: verifyIdentityKey,
            status: 'denied',
            isSuperAdmin: false,
          });
          showAlert?.('Akses ditolak. Khusus Admin & Pengurus.', 'warning');
          navigateToRoute?.('beranda', { replace: true, silent: true });
        }
      })
      .catch(() => {
        if (cancelled) return;
        setGuardState({
          key: verifyIdentityKey,
          status: 'denied',
          isSuperAdmin: false,
        });
        showAlert?.('Gagal memverifikasi hak akses.', 'error');
        navigateToRoute?.('beranda', { replace: true, silent: true });
      });

    return () => {
      cancelled = true;
    };
  }, [isAuthPresent, isAccessLoading, hasLocalRole, verifyIdentityKey, showAlert, navigateToRoute]);

  // Early-return guard: cegah mounting sub-modul & kueri sebelum autentikasi/role valid
  if (!isAuthPresent || (!isAccessLoading && !hasLocalRole)) {
    return null;
  }

  if (isAccessLoading) {
    return (
      <div className="surface-card rounded-2xl p-6 mb-6 animate-fade-in">
        <AdminSubViewSkeleton />
      </div>
    );
  }

  if (isSupabaseConfigured) {
    if (guardState.key !== verifyIdentityKey || guardState.status === 'pending') {
      return (
        <div className="surface-card rounded-2xl p-6 mb-6 animate-fade-in">
          <div className="flex items-center gap-3 text-sm font-bold text-[var(--text-primary)]">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-royal)]" />
            <span>Memverifikasi hak akses pengelola...</span>
          </div>
        </div>
      );
    }

    if (guardState.status !== 'authorized') {
      return null;
    }
  }

  const verifiedSuperAdmin = isSupabaseConfigured ? guardState.isSuperAdmin : Boolean(isAdmin);

  return (
    <AdminPanelContent
      isAdmin={verifiedSuperAdmin}
      userRoles={userRoles}
      showAlert={showAlert}
      showConfirm={showConfirm}
    />
  );
}