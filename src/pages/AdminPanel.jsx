import {
  Component,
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
  Activity,
  AlertTriangle,
  ArrowLeft,
  Award,
  Bell,
  BookOpen,
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  Flag,
  KeyRound,
  Loader2,
  Megaphone,
  Plus,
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
} from 'lucide-react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import { sendPortalNotification } from '../utils/notificationHelper';
import {
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  SAFE_ACCESS_DENIED_MESSAGES,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  logSafeSecurityEvent,
  mapSupabaseError,
  normalizeEmail,
  onPortalEvent,
  readClientHealthSummary,
  readSecureStorageJson,
  readStorageJson,
  recordClientTelemetryError,
  sanitizePlainText,
  sanitizeThreadIdParam,
  verifyAuthorizedAdmin,
  withTransientRetry,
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
  { id: 'panitia', label: 'Panitia Kegiatan', badgeCls: 'badge-indigo' },
  { id: 'sekretaris', label: 'Sekretaris / PJ Akademik', badgeCls: 'badge-warning' },
  { id: 'bendahara', label: 'Bendahara Kas', badgeCls: 'badge-success' },
];

const NOTIF_CATEGORIES = [
  { id: 'pengumuman', label: 'Pengumuman', defaultTab: 'beranda', badgeCls: 'badge-info' },
  { id: 'jadwal', label: 'Info Jadwal', defaultTab: 'jadwal', badgeCls: 'badge-indigo' },
  { id: 'tugas', label: 'Tugas Kuliah', defaultTab: 'tugas', badgeCls: 'badge-warning' },
  { id: 'kegiatan', label: 'Kegiatan Kelas', defaultTab: 'kegiatan', badgeCls: 'badge-success' },
  { id: 'forum', label: 'Diskusi Forum', defaultTab: 'forum', badgeCls: 'badge-royal' },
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
      <div className="flex items-center justify-between pb-3 border-b border-[var(--border-widget)]">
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

class AdminSubViewErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
    this.handleRetry = this.handleRetry.bind(this);
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error) {
    recordClientTelemetryError('admin-subview', error);
  }

  componentDidUpdate(prevProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  handleRetry() {
    this.setState({ hasError: false });
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="surface-sub rounded-2xl p-6 text-center space-y-3 animate-fade-in">
          <div className="w-11 h-11 rounded-2xl badge-warning flex items-center justify-center mx-auto">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-extrabold text-[var(--text-primary)]">
              Gagal Memuat Modul
            </h3>
            <p className="text-xs text-[var(--text-secondary)]">
              Terjadi kendala saat menampilkan bagian ini.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="btn-primary tactile-btn px-4 py-2 text-xs"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Muat Ulang Bagian Ini</span>
            </button>
            {typeof this.props.onBack === 'function' && (
              <button
                type="button"
                onClick={this.props.onBack}
                className="btn-ghost px-4 py-2 text-xs"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Kembali ke Menu</span>
              </button>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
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

  const hasUnsavedDraft = Boolean(title.trim() || message.trim());

  const handleSafeBack = useCallback(() => {
    if (hasUnsavedDraft && typeof showConfirm === 'function') {
      showConfirm(
        'Draf broadcast belum dikirim. Keluar dan buang perubahan?',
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
  }, [hasUnsavedDraft, showConfirm, onBack]);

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
      const { data, error } = await withTransientRetry(() =>
        supabase
          .from('portal_notifications')
          .select('id, category, sender_name, title, message, target_tab, read_by, created_at')
          .ilike('recipient_email', 'all')
          .order('created_at', { ascending: false })
          .limit(15)
      );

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
      : 'pengumuman';
    const matchedMeta = NOTIF_CATEGORIES.find((c) => c.id === validCat);
    setCategory(validCat);
    setTargetTab(
      VALID_TARGET_TABS.has(item.target_tab)
        ? item.target_tab
        : matchedMeta?.defaultTab || 'beranda'
    );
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
    const defaultTabForCat =
      NOTIF_CATEGORIES.find((c) => c.id === safeCategory)?.defaultTab || 'beranda';
    const safeTargetTab = VALID_TARGET_TABS.has(targetTab) ? targetTab : defaultTabForCat;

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

      const notifType =
        safeCategory === 'tugas'
          ? 'deadline'
          : safeCategory === 'jadwal'
          ? 'update'
          : safeCategory === 'pengumuman'
          ? 'announcement'
          : 'event';

      const result = await sendPortalNotification({
        category: safeCategory,
        type: notifType,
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
      showAlert?.('Broadcast terkirim.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal mengirim broadcast.'), 'error');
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
          showAlert?.('Broadcast dihapus.', 'sukses');
        } catch (err) {
          if (isMountedRef.current) {
            setHistoryList(prev);
            writeBroadcastCache(prev);
          }
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus broadcast.'), 'error');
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
      <div className="flex items-center justify-between gap-3 pb-3.5 border-b border-[var(--border-widget)]">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h3 className="text-base font-extrabold text-[var(--text-primary)]">Broadcast</h3>
          <span className="badge-royal text-[11px] font-bold px-2.5 py-0.5 rounded-full">
            Semua Akun
          </span>
        </div>
        <button
          type="button"
          onClick={handleSafeBack}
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
          className="lg:col-span-3 surface-sub p-4 sm:p-5 rounded-2xl space-y-3.5"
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
                className="w-full px-3 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
                Tujuan
              </label>
              <select
                value={targetTab}
                aria-label="Tab tujuan notifikasi"
                onChange={(e) => setTargetTab(e.target.value)}
                className="w-full px-3 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
                className="w-full px-3 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
              className="w-full px-3.5 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs sm:text-sm font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
            />
          </div>

          <div>
            <div className="flex justify-between items-center mb-1">
              <label className="text-[11px] font-bold text-[var(--text-secondary)]">
                Keterangan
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
              className="w-full p-3 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
            />
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={sending || !title.trim()}
              className="btn-primary tactile-btn px-4 py-2.5 text-xs"
            >
              {sending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>{sending ? 'Mengirim...' : 'Kirim'}</span>
            </button>
          </div>
        </form>

        {/* Pratinjau Lonceng */}
        <div className="lg:col-span-2 surface-sub p-4 sm:p-5 rounded-2xl flex flex-col justify-between space-y-3">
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

            <div className="surface-widget p-3.5 rounded-xl border-l-[3px] border-l-[var(--accent-royal)] flex items-start gap-3">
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
                  <p className="text-[11.5px] text-[var(--text-secondary)] line-clamp-2 bg-[var(--surface-sub)] px-2.5 py-1.5 rounded-lg border border-[var(--border-widget)]">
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
            Riwayat ({historyList.length})
          </span>
          <button
            type="button"
            disabled={refreshingHistory}
            onClick={handleRefreshHistory}
            aria-label="Segarkan riwayat broadcast"
            title="Segarkan"
            className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 ${
                refreshingHistory ? 'animate-spin text-[var(--accent-royal)]' : ''
              }`}
            />
          </button>
        </div>

        {loadingHistory ? (
          <div className="space-y-2" aria-hidden="true">
            {[1, 2].map((n) => (
              <div key={n} className="h-14 rounded-xl skeleton-shimmer" />
            ))}
          </div>
        ) : historyList.length === 0 ? (
          <div className="surface-sub p-6 text-center border-dashed border-[var(--border-strong)] rounded-2xl text-xs text-[var(--text-muted)]">
            Belum ada riwayat.
          </div>
        ) : (
          <div className="surface-sub divide-y divide-[var(--border-widget)] rounded-2xl overflow-hidden">
            {historyList.map((item) => {
              const catMeta =
                NOTIF_CATEGORIES.find((c) => c.id === item.category) || NOTIF_CATEGORIES[0];
              const readCount = Array.isArray(item.read_by) ? item.read_by.length : 0;
              const isDeleting = deletingId === String(item.id);

              return (
                <div
                  key={item.id}
                  className="bg-transparent p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[var(--surface-widget)] transition-colors duration-150"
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
                      className="inline-flex items-center gap-1 text-[11px] font-bold bg-[var(--surface-1)] text-[var(--text-primary)] border border-[var(--border-widget)] px-2.5 py-1.5 rounded-lg tabular-nums"
                    >
                      <Eye className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>{readCount}</span>
                    </span>

                    <button
                      type="button"
                      onClick={() => handleReuseBroadcast(item)}
                      title="Salin ke form"
                      aria-label="Salin konten broadcast ke form"
                      className="w-9 h-9 rounded-full bg-[var(--surface-1)] hover:bg-[var(--accent-royal-soft)] border border-[var(--border-widget)] text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                    >
                      <Copy className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => handleDeleteBroadcast(item)}
                      title="Hapus"
                      aria-label="Hapus broadcast"
                      className="w-9 h-9 rounded-full bg-[var(--surface-1)] hover:bg-[var(--status-danger-bg)] border border-[var(--border-widget)] text-[var(--status-danger-text)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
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

/**
 * Antrean Moderasi Laporan Forum (V2.0 Alpha — menggunakan public.portal_notifications type = 'report').
 */
function ModerationQueueManager({ isAdmin, onBack, showAlert, showConfirm }) {
  const portalCtx = usePortalData();
  const navigateToRoute = portalCtx?.navigateToRoute;

  const [reports, setReports] = useState([]);
  const [filterStatus, setFilterStatus] = useState('pending');
  const [loading, setLoading] = useState(() => isSupabaseConfigured);
  const [busyId, setBusyId] = useState('');

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchReports = useCallback(async () => {
    if (!isAdmin || !isSupabaseConfigured) {
      if (isMountedRef.current) setLoading(false);
      return;
    }

    const seq = ++fetchSeqRef.current;
    try {
      const { data, error } = await withTransientRetry(() =>
        supabase
          .from('portal_notifications')
          .select('id, title, message, sender_name, target_id, is_read, created_at')
          .eq('type', 'report')
          .order('created_at', { ascending: false })
          .limit(30)
      );

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;
      if (!error && Array.isArray(data)) {
        setReports(data);
      }
    } catch {
      // Abaikan gangguan jaringan sementara
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [isAdmin]);

  useEffect(() => {
    fetchReports();
    const debounced = createDebouncedFn(fetchReports, 350);

    let cancelled = false;
    let channel = null;
    const joinTimer = isSupabaseConfigured
      ? window.setTimeout(() => {
          if (cancelled || !isMountedRef.current) return;
          const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          channel = supabase
            .channel(`admin-moderation-queue-${uid}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'portal_notifications' },
              debounced
            )
            .subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    return () => {
      cancelled = true;
      if (joinTimer) window.clearTimeout(joinTimer);
      debounced.cancel();
      if (channel) supabase.removeChannel(channel);
    };
  }, [fetchReports]);

  const handleToggleResolved = async (item) => {
    if (!isAdmin || busyId === String(item.id) || !isSupabaseConfigured) return;
    const nextRead = !item.is_read;
    setBusyId(String(item.id));
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized || !authCheck.isSuperAdmin) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { data: updatedRows, error } = await supabase
        .from('portal_notifications')
        .update({ is_read: nextRead })
        .eq('id', item.id)
        .select('id');

      if (error || !updatedRows || updatedRows.length === 0) {
        throw error || new Error('42501');
      }

      logSafeSecurityEvent('moderation_report_status', {
        resolved: String(nextRead),
      });

      if (isMountedRef.current) {
        setReports((prev) =>
          prev.map((r) => (r.id === item.id ? { ...r, is_read: nextRead } : r))
        );
      }
      showAlert?.(nextRead ? 'Laporan ditandai selesai.' : 'Laporan dibuka kembali.', 'sukses');
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal memperbarui status laporan.'), 'error');
    } finally {
      if (isMountedRef.current) setBusyId('');
    }
  };

  const handleDeleteReport = (item) => {
    if (!isAdmin || !isSupabaseConfigured) return;
    showConfirm?.(
      `Hapus catatan laporan "${item.title}"?`,
      async () => {
        setBusyId(String(item.id));
        try {
          const authCheck = await verifyAuthorizedAdmin(supabase);
          if (!authCheck.authorized || !authCheck.isSuperAdmin) {
            showAlert?.('Akses admin tidak terverifikasi.', 'error');
            return;
          }
          const { data: deletedRows, error } = await supabase
            .from('portal_notifications')
            .delete()
            .eq('id', item.id)
            .select('id');
          if (error || !deletedRows || deletedRows.length === 0) {
            throw error || new Error('42501');
          }
          if (isMountedRef.current) {
            setReports((prev) => prev.filter((r) => r.id !== item.id));
          }
          showAlert?.('Laporan dihapus.', 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus laporan.'), 'error');
        } finally {
          if (isMountedRef.current) setBusyId('');
        }
      },
      {
        title: 'Hapus Laporan?',
        variant: 'danger',
        targetLabel: item.title,
        confirmText: 'Hapus',
        requireAck: false,
      }
    );
  };

  const { counts, filteredReports } = useMemo(() => {
    let pending = 0;
    let resolved = 0;
    reports.forEach((r) => {
      if (r.is_read) resolved += 1;
      else pending += 1;
    });
    const list = reports.filter((r) => {
      if (filterStatus === 'pending') return !r.is_read;
      if (filterStatus === 'resolved') return Boolean(r.is_read);
      return true;
    });
    return {
      counts: { all: reports.length, pending, resolved },
      filteredReports: list,
    };
  }, [reports, filterStatus]);

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-[var(--border-widget)]">
        <div className="flex items-center gap-2.5">
          <h3 className="text-base font-extrabold text-[var(--text-primary)]">
            Antrean Moderasi
          </h3>
          {counts.pending > 0 && (
            <span className="badge-warning text-[11px] font-extrabold px-2.5 py-0.5 rounded-full tabular-nums">
              {counts.pending} Menunggu
            </span>
          )}
        </div>
        <button type="button" onClick={onBack} className="btn-ghost px-3.5 py-2 text-xs group">
          <ArrowLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" />
          <span>Kembali</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="segmented-control" role="group" aria-label="Filter status moderasi">
          {[
            { id: 'pending', label: 'Menunggu', count: counts.pending },
            { id: 'resolved', label: 'Selesai', count: counts.resolved },
            { id: 'all', label: 'Semua', count: counts.all },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={filterStatus === tab.id}
              onClick={() => setFilterStatus(tab.id)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer tabular-nums ${
                filterStatus === tab.id
                  ? 'bg-[var(--accent-royal)] text-white'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span>{tab.label}</span>
              {tab.count > 0 && <span className="text-[10px]">({tab.count})</span>}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={fetchReports}
          aria-label="Segarkan antrean moderasi"
          className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
        </button>
      </div>

      {loading ? (
        <div className="space-y-2.5" aria-hidden="true">
          {[1, 2].map((n) => (
            <div key={n} className="h-20 rounded-2xl skeleton-shimmer" />
          ))}
        </div>
      ) : filteredReports.length === 0 ? (
        <div className="surface-sub p-8 text-center border-dashed border-[var(--border-strong)] rounded-2xl text-xs text-[var(--text-muted)]">
          Tidak ada laporan pada filter ini.
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredReports.map((item) => {
            const safeThreadId = sanitizeThreadIdParam(String(item.target_id || ''));
            const isBusy = busyId === String(item.id);
            return (
              <div
                key={item.id}
                className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  item.is_read
                    ? 'bg-[var(--bg-muted)] border-[var(--border-widget)]'
                    : 'surface-widget border-l-[3px] border-l-[var(--status-warning-text)]'
                }`}
              >
                <div className="min-w-0 space-y-1 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                        item.is_read ? 'badge-success' : 'badge-warning'
                      }`}
                    >
                      {item.is_read ? 'Selesai' : 'Menunggu Tinjauan'}
                    </span>
                    <span className="text-[11px] font-bold text-[var(--text-secondary)]">
                      Pelapor: {item.sender_name || 'Anggota'}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      • {formatShortDate(item.created_at)}
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
                    {item.title}
                  </p>
                  {item.message && (
                    <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                      {item.message}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {safeThreadId && typeof navigateToRoute === 'function' && (
                    <button
                      type="button"
                      onClick={() => navigateToRoute('forum', { threadId: safeThreadId })}
                      className="btn-ghost px-3 py-1.5 text-xs"
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                      <span>Buka Diskusi</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleToggleResolved(item)}
                    className={`${
                      item.is_read ? 'btn-ghost' : 'btn-success'
                    } px-3 py-1.5 text-xs disabled:opacity-50`}
                  >
                    {isBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    <span>{item.is_read ? 'Buka Lagi' : 'Selesaikan'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleDeleteReport(item)}
                    aria-label="Hapus laporan"
                    className="badge-danger w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer disabled:opacity-50"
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
  );
}

/**
 * Dashboard Kesehatan Sistem & Backup Snapshot Operasional (V2.0 Alpha — Khusus Super Admin).
 */
function SystemHealthBackupManager({ isAdmin, onBack, showAlert }) {
  const portalCtx = usePortalData();
  const systemHealth = portalCtx?.systemHealth || readClientHealthSummary();
  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);

  const [pingResult, setPingResult] = useState(null);
  const [pinging, setPinging] = useState(false);
  const [exporting, setExporting] = useState(false);

  const handlePingDatabase = async () => {
    if (!isSupabaseConfigured || pinging) return;
    setPinging(true);
    const start = performance.now();
    try {
      const { error } = await supabase.from('pengaturan').select('id').limit(1);
      const latencyMs = Math.round(performance.now() - start);
      if (error) throw error;
      setPingResult({ ok: true, latencyMs, checkedAt: new Date().toISOString() });
    } catch {
      setPingResult({ ok: false, latencyMs: null, checkedAt: new Date().toISOString() });
    } finally {
      setPinging(false);
    }
  };

  const handleExportSafeBackup = async () => {
    if (!isAdmin || !isSupabaseConfigured || exporting) return;
    setExporting(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized || !authCheck.isSuperAdmin) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const [pengaturanRes, matkulRes, jadwalRes, tugasRes, kegiatanRes, seminarRes, randRes] =
        await Promise.all([
          supabase.from('pengaturan').select('id, data'),
          supabase.from('matkul').select('id, nama, dosen, semester, modul'),
          supabase
            .from('jadwal_kuliah')
            .select('id, semester, hari, jam, matkul, dosen, ruang, status_kelas, catatan_kelas'),
          supabase
            .from('tugas_kuliah')
            .select(
              'id, semester, matkul, judul, deskripsi, deadline, link_kumpul, kategori, label, tanggal_mulai, jenis_kumpul'
            ),
          supabase.from('kegiatan').select('id, nama, ikon, deskripsi, status'),
          supabase
            .from('seminar_workshop')
            .select(
              'id, judul, kategori, pembicara, lokasi, waktu_mulai, waktu_selesai, deskripsi, link_daftar'
            ),
          supabase
            .from('riwayat_randomizer')
            .select('id, judul, groups, created_at')
            .order('created_at', { ascending: false })
            .limit(20),
        ]);

      const queryEntries = [
        ['pengaturan', pengaturanRes],
        ['matkul', matkulRes],
        ['jadwal_kuliah', jadwalRes],
        ['tugas_kuliah', tugasRes],
        ['kegiatan', kegiatanRes],
        ['seminar_workshop', seminarRes],
        ['riwayat_randomizer', randRes],
      ];

      const failedTables = queryEntries
        .filter(([, res]) => Boolean(res?.error))
        .map(([name]) => name);

      if (failedTables.length === queryEntries.length) {
        throw pengaturanRes.error || new Error('Gagal membaca data backup.');
      }

      const snapshot = {
        meta: {
          portal: kodeKelas,
          version: systemHealth.version,
          exportedAt: new Date().toISOString(),
          partial: failedTables.length > 0,
          failedTables,
          note: 'Snapshot operasional kelas (tanpa email, token, kode aktivasi, maupun thread privat; riwayat_randomizer memuat nama/NIM anggota kelompok).',
        },
        pengaturan: pengaturanRes.error ? [] : pengaturanRes.data || [],
        matkul: matkulRes.error ? [] : matkulRes.data || [],
        jadwal_kuliah: jadwalRes.error ? [] : jadwalRes.data || [],
        tugas_kuliah: tugasRes.error ? [] : tugasRes.data || [],
        kegiatan: kegiatanRes.error ? [] : kegiatanRes.data || [],
        seminar_workshop: seminarRes.error ? [] : seminarRes.data || [],
        riwayat_randomizer: randRes.error ? [] : randRes.data || [],
      };

      const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `backup-portal-${kodeKelas.toLowerCase()}-${dateStamp}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);

      logSafeSecurityEvent('admin_backup_exported', {
        scope: 'operational',
        partial: String(failedTables.length > 0),
      });

      if (failedTables.length > 0) {
        showAlert?.(
          `Backup parsial diunduh. Gagal memuat: ${failedTables.join(', ')}.`,
          'warning'
        );
      } else {
        showAlert?.('Backup operasional JSON berhasil diunduh.', 'sukses');
      }
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal mengekspor backup.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-[var(--border-widget)]">
        <div className="flex items-center gap-2.5">
          <h3 className="text-base font-extrabold text-[var(--text-primary)]">
            Kesehatan Sistem &amp; Backup
          </h3>
          <span className="badge-indigo text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full">
            {systemHealth.version}
          </span>
        </div>
        <button type="button" onClick={onBack} className="btn-ghost px-3.5 py-2 text-xs group">
          <ArrowLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" />
          <span>Kembali</span>
        </button>
      </div>

      {/* Ringkasan Status */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="surface-sub p-4 rounded-2xl space-y-1">
          <span className="text-[11px] font-bold text-[var(--text-muted)]">Jaringan Klien</span>
          <p className="text-sm font-extrabold text-[var(--text-primary)]">
            {systemHealth.online ? 'Online' : 'Offline'}
          </p>
        </div>

        <div className="surface-sub p-4 rounded-2xl space-y-1">
          <span className="text-[11px] font-bold text-[var(--text-muted)]">Supabase</span>
          <p className="text-sm font-extrabold text-[var(--text-primary)]">
            {systemHealth.supabaseConfigured ? 'Terkonfigurasi' : 'Belum Aktif'}
          </p>
        </div>

        <div className="surface-sub p-4 rounded-2xl space-y-1">
          <span className="text-[11px] font-bold text-[var(--text-muted)]">Realtime</span>
          <p className="text-sm font-extrabold text-[var(--text-primary)] capitalize">
            {systemHealth.realtimeStatus || 'connecting'}
          </p>
        </div>

        <div className="surface-sub p-4 rounded-2xl space-y-1">
          <span className="text-[11px] font-bold text-[var(--text-muted)]">Error Sesi Ini</span>
          <p className="text-sm font-extrabold text-[var(--text-primary)] tabular-nums">
            {systemHealth.errorCount} tercatat
          </p>
        </div>
      </div>

      {/* Uji Koneksi & Backup */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="surface-sub p-4 sm:p-5 rounded-2xl space-y-3">
          <div className="flex items-center gap-2.5">
            <Database className="w-4 h-4 text-[var(--accent-cyan)]" />
            <h4 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)]">
              Uji Latensi Database
            </h4>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Memeriksa waktu respons baca ringan ke tabel <code>pengaturan</code> Supabase.
          </p>
          {pingResult && (
            <p
              className={`text-xs font-bold tabular-nums ${
                pingResult.ok
                  ? 'text-[var(--status-success-text)]'
                  : 'text-[var(--status-danger-text)]'
              }`}
            >
              {pingResult.ok
                ? `Sehat · ${pingResult.latencyMs} ms (${formatShortDate(pingResult.checkedAt)})`
                : 'Gagal menghubungi database.'}
            </p>
          )}
          <button
            type="button"
            disabled={pinging || !isSupabaseConfigured}
            onClick={handlePingDatabase}
            className="btn-primary tactile-btn px-4 py-2 text-xs"
          >
            {pinging ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Activity className="w-3.5 h-3.5" />
            )}
            <span>{pinging ? 'Menguji...' : 'Uji Koneksi DB'}</span>
          </button>
        </div>

        <div className="surface-sub p-4 sm:p-5 rounded-2xl space-y-3">
          <div className="flex items-center gap-2.5">
            <Download className="w-4 h-4 text-[var(--accent-cyan)]" />
            <h4 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)]">
              Backup Operasional (JSON)
            </h4>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Ekspor snapshot pengaturan, matkul, jadwal, tugas, kegiatan, seminar &amp; arsip
            randomizer (tanpa email, token, kode aktivasi, maupun thread privat).
          </p>
          <button
            type="button"
            disabled={exporting || !isSupabaseConfigured}
            onClick={handleExportSafeBackup}
            className="btn-success tactile-btn px-4 py-2 text-xs"
          >
            {exporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>{exporting ? 'Menyiapkan...' : 'Unduh Backup JSON'}</span>
          </button>
        </div>
      </div>

      {/* Telemetry Error Teredaksi */}
      <div className="surface-sub p-4 sm:p-5 rounded-2xl space-y-2.5">
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
          Log Error Teredaksi (Sesi Klien)
        </h4>
        {Array.isArray(systemHealth.recentErrors) && systemHealth.recentErrors.length > 0 ? (
          <div className="surface-widget divide-y divide-[var(--border-widget)] rounded-xl overflow-hidden text-xs">
            {systemHealth.recentErrors.map((err, idx) => (
              <div
                key={`${err.ts}-${idx}`}
                className="px-3.5 py-2 flex items-center justify-between gap-2"
              >
                <span className="font-mono font-bold text-[var(--status-danger-text)] truncate">
                  [{err.source}] {err.code}
                </span>
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                  {formatShortDate(err.ts)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-[var(--text-muted)]">
            Tidak ada error runtime tercatat pada sesi ini.
          </p>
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
        withTransientRetry(() =>
          supabase
            .from('user_roles')
            .select(
              'id, user_email, nim, nama, role, kegiatan_id, created_at, kegiatan ( id, nama, status )'
            )
            .order('created_at', { ascending: false })
        ),
        withTransientRetry(() =>
          supabase.from('mahasiswa').select('nim, nama, email').order('nama', { ascending: true })
        ),
        withTransientRetry(() =>
          supabase.from('kegiatan').select('id, nama, status').order('nama', { ascending: true })
        ),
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

    window.addEventListener('storage', handleStorageSync);
    return () => {
      cancelled = true;
      if (joinTimer) window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      unsubAnggota();
      unsubKegiatan();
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
        showAlert?.(mapSupabaseError(error, 'Gagal menambahkan peran.'), 'error');
        return;
      }

      logSafeSecurityEvent('role_assigned', {
        role: selectedRole,
        scoped: Boolean(targetKegiatanId),
      });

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
      showAlert?.(mapSupabaseError(err, 'Gagal menambahkan peran.'), 'error');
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
            showAlert?.(mapSupabaseError(error, 'Gagal mencabut peran.'), 'error');
            return;
          }

          logSafeSecurityEvent('role_revoked', { role: item.role || 'unknown' });

          await fetchData();
          emitPortalEvent(PORTAL_EVENTS.ROLES_UPDATED || 'sifp013-roles-updated', {
            action: 'revoke',
            id: item.id,
          });
          showAlert?.(`Akses ${item.nama || item.user_email} dicabut.`, 'sukses');
        } catch (err) {
          showAlert?.(mapSupabaseError(err, 'Gagal mencabut peran.'), 'error');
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
        holdToConfirm: true,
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
      <div className="flex items-center justify-between gap-3 pb-3.5 border-b border-[var(--border-widget)]">
        <div className="flex items-center gap-2.5">
          <h3 className="text-base font-extrabold text-[var(--text-primary)]">Hak Akses</h3>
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
        className="surface-sub p-4 sm:p-5 rounded-2xl grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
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
              className="w-24 px-2 py-0.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-lg text-[10.5px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-royal)] transition-colors duration-150"
            />
          </div>
          <select
            value={selectedNim}
            aria-label="Pilih mahasiswa"
            onChange={(e) => setSelectedNim(e.target.value)}
            className="w-full px-3 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
            className="w-full px-3 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
              className="w-full px-3 py-2 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
          className="btn-success tactile-btn px-4 py-2 text-xs h-[36px]"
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
            className="w-full pl-9 pr-9 py-2 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
          />
          {searchRole && (
            <button
              type="button"
              onClick={() => setSearchRole('')}
              aria-label="Hapus pencarian"
              className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      <span className="sr-only" aria-live="polite">
        {filteredRolesList.length} delegasi peran ditampilkan
      </span>

      {loading ? (
        <div className="space-y-2.5" aria-hidden="true">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-12 rounded-xl skeleton-shimmer" />
          ))}
        </div>
      ) : filteredRolesList.length === 0 ? (
        <div className="surface-sub p-8 text-center border-dashed border-[var(--border-strong)] rounded-2xl text-xs text-[var(--text-muted)]">
          {rolesList.length === 0 ? 'Belum ada delegasi.' : 'Data tidak ditemukan.'}
        </div>
      ) : (
        <div className="surface-sub overflow-x-auto rounded-2xl">
          <table aria-label="Daftar delegasi hak akses pengurus" className="w-full text-left text-xs">
            <thead className="bg-[var(--surface-sub)] text-[var(--text-secondary)] uppercase border-b border-[var(--border-widget)]">
              <tr>
                <th scope="col" className="px-4 py-3 font-extrabold">
                  Mahasiswa
                </th>
                <th scope="col" className="px-4 py-3 font-extrabold">
                  Email
                </th>
                <th scope="col" className="px-4 py-3 font-extrabold">
                  Peran
                </th>
                <th scope="col" className="px-4 py-3 text-right font-extrabold">
                  Aksi
                </th>
              </tr>
            </thead>
            <tbody className="bg-transparent divide-y divide-[var(--border-widget)]">
              {filteredRolesList.map((item) => {
                const roleMeta = ROLE_OPTIONS.find((r) => r.id === item.role);
                const isRevoking = revokingId === String(item.id);
                return (
                  <tr
                    key={item.id}
                    className="hover:bg-[var(--surface-widget)] transition-colors duration-150"
                  >
                    <td className="px-4 py-3 font-bold text-[var(--text-primary)]">
                      {item.nama || '-'}{' '}
                      {item.nim && (
                        <span className="text-[var(--text-muted)] font-mono font-normal tabular-nums">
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
                            'bg-[var(--surface-sub)] text-[var(--text-secondary)] border border-[var(--border-widget)]'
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
                        className="badge-danger active:scale-95 px-2.5 py-1.5 rounded-xl font-bold inline-flex items-center gap-1 cursor-pointer transition-transform duration-150 disabled:opacity-50"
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

function AdminPanelContent({
  isAdmin = false,
  userRoles = [],
  showAlert,
  showConfirm,
  onNavigateHome,
}) {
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
        title: 'Broadcast',
        desc: 'Siaran notifikasi kelas',
        icon: <Megaphone className="w-5 h-5" />,
        roles: ['sekretaris', 'panitia'],
      },
      {
        id: 'kegiatan',
        title: 'Kegiatan',
        desc:
          !isAdmin && panitiaScopes.length > 0
            ? panitiaScopes.join(', ')
            : 'Agenda & makrab',
        icon: <CalendarDays className="w-5 h-5" />,
        roles: ['panitia'],
      },
      {
        id: 'seminar',
        title: 'Seminar',
        desc: 'Agenda beranda',
        icon: <Presentation className="w-5 h-5" />,
        roles: ['sekretaris', 'panitia'],
      },
      {
        id: 'tugas',
        title: 'Tugas',
        desc: 'Tenggat & link kumpul',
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
        title: 'Jadwal',
        desc: 'Roster & status kelas',
        icon: <CalendarRange className="w-5 h-5" />,
        roles: ['sekretaris'],
      },
      {
        id: 'pengurus',
        title: 'Pengurus',
        desc: 'Struktur KM & pengurus',
        icon: <Award className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'fitur',
        title: 'Fitur & Flags',
        desc: 'Modul, flags V2 & scheduler',
        icon: <Sliders className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'moderasi',
        title: 'Moderasi',
        desc: 'Antrean laporan forum',
        icon: <Flag className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'kesehatan',
        title: 'Kesehatan & Backup',
        desc: 'Status sistem & ekspor JSON',
        icon: <Activity className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'roles',
        title: 'Hak Akses',
        desc: 'Delegasi peran',
        icon: <Shield className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'mhs',
        title: 'Mahasiswa',
        desc: 'Master anggota',
        icon: <Users className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'akun',
        title: 'Akun',
        desc: 'Kode, reset & unlink',
        icon: <KeyRound className="w-5 h-5" />,
        roles: [],
      },
      {
        id: 'settings',
        title: 'Semester',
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
    return (
      <div className="surface-widget rounded-2xl p-6 mb-6 text-center space-y-3 animate-fade-in">
        <div className="w-11 h-11 rounded-2xl badge-info flex items-center justify-center mx-auto">
          <Shield className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h3 className="text-sm font-extrabold text-[var(--text-primary)]">
            Belum Ada Modul Pengelola
          </h3>
          <p className="text-xs text-[var(--text-secondary)]">
            Peran Anda saat ini belum memiliki modul manajemen pada panel ini.
          </p>
        </div>
        {typeof onNavigateHome === 'function' && (
          <button
            type="button"
            onClick={onNavigateHome}
            className="btn-ghost px-4 py-2 text-xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Kembali ke Beranda</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="surface-widget rounded-2xl overflow-hidden mb-6 animate-fade-in">
      <div
        aria-hidden="true"
        className={`h-[2.5px] w-full bg-gradient-to-r ${
          isAdmin
            ? 'from-[#E11D48] via-[#3B82F6] to-[#38BDF8]'
            : 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]'
        }`}
      />

      <div className="px-5 sm:px-6 py-4 border-b border-[var(--border-widget)] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] tracking-tight">
          {isAdmin ? 'Admin' : 'Pengurus'}
        </h2>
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
                  className="w-full pl-9 pr-9 py-2 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                />
                {menuSearch && (
                  <button
                    type="button"
                    onClick={() => setMenuSearch('')}
                    aria-label="Hapus pencarian"
                    className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            <span className="sr-only" aria-live="polite">
              {filteredMenuCards.length} modul admin ditampilkan
            </span>

            {filteredMenuCards.length === 0 ? (
              <div className="surface-sub p-8 text-center border-dashed border-[var(--border-strong)] rounded-2xl text-xs text-[var(--text-muted)]">
                Modul tidak ditemukan.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {filteredMenuCards.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => handleSelectView(card.id)}
                    className="surface-sub flex items-center justify-between gap-3 p-4 rounded-2xl hover:border-[var(--accent-royal-border)] active:scale-[0.98] transition-colors duration-150 text-left group cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-11 h-11 rounded-xl badge-info flex items-center justify-center shrink-0">
                        {card.icon}
                      </div>
                      <div className="min-w-0">
                        <span className="font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-150 text-sm block truncate">
                          {card.title}
                        </span>
                        <span className="text-xs text-[var(--text-muted)] block truncate mt-0.5">
                          {card.desc}
                        </span>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] shrink-0" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {safeActiveView !== 'menu' && (
          <AdminSubViewErrorBoundary
            resetKey={safeActiveView}
            onBack={() => handleSelectView('menu')}
          >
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

              {safeActiveView === 'moderasi' && isAdmin && (
                <ModerationQueueManager
                  isAdmin={isAdmin}
                  onBack={() => handleSelectView('menu')}
                  showAlert={showAlert}
                  showConfirm={showConfirm}
                />
              )}

              {safeActiveView === 'kesehatan' && isAdmin && (
                <SystemHealthBackupManager
                  isAdmin={isAdmin}
                  onBack={() => handleSelectView('menu')}
                  showAlert={showAlert}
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

              {(safeActiveView === 'pengurus' || safeActiveView === 'fitur') && (
                <AdminFiturKelas
                  key={safeActiveView}
                  initialView={safeActiveView}
                  isAdmin={isAdmin}
                  onBack={() => handleSelectView('menu')}
                  showAlert={showAlert}
                  showConfirm={showConfirm}
                />
              )}

              {(safeActiveView === 'matkul' ||
                safeActiveView === 'jadwal' ||
                safeActiveView === 'tugas') && (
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
                  userRoles={userRoles}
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
          </AdminSubViewErrorBoundary>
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
    status: 'pending',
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
          logSafeSecurityEvent('admin_panel_guard_denied', { httpStatus: 403 });
          setGuardState({
            key: verifyIdentityKey,
            status: 'denied',
            isSuperAdmin: false,
          });
          showAlert?.(SAFE_ACCESS_DENIED_MESSAGES.FORBIDDEN, 'warning');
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

  if (!isAuthPresent || (!isAccessLoading && !hasLocalRole)) {
    return null;
  }

  if (isAccessLoading) {
    return (
      <div className="surface-widget rounded-2xl p-6 mb-6 animate-fade-in">
        <AdminSubViewSkeleton />
      </div>
    );
  }

  if (isSupabaseConfigured) {
    if (guardState.key !== verifyIdentityKey || guardState.status === 'pending') {
      return (
        <div className="surface-widget rounded-2xl p-6 mb-6 animate-fade-in">
          <div className="flex items-center gap-3 text-sm font-bold text-[var(--text-primary)]">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-royal)]" />
            <span>Memverifikasi hak akses...</span>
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
      onNavigateHome={() => navigateToRoute?.('beranda', { replace: true })}
    />
  );
}