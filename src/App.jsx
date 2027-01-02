import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import './App.css';
import { isSupabaseConfigured, supabase } from './lib/supabase';
import { PortalProvider, usePortalData } from './context/PortalContext';
import {
  ADMIN_ONLY_ROUTES,
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  PORTAL_ROUTE_CONFIG,
  SAFE_ACCESS_DENIED_MESSAGES,
  UI_PREFS_STORAGE_KEY,
  applyUiPreferencesToDocument,
  buildSafeRoutePath,
  clearActiveSessionRoute,
  clearPendingForumThreadId,
  clearPendingPostLoginRoute,
  clearPortalSensitiveStorage,
  consumePendingForumThreadId,
  consumePendingPostLoginRoute,
  createDebouncedFn,
  createThrottledFn,
  emitPortalEvent,
  evaluateFeatureFlag,
  evaluateRouteAccess,
  getRouteSeoMeta,
  isPwaInstallInCooldown,
  isSupabaseAuthCallbackHash,
  logSafeSecurityEvent,
  normalizeEmail,
  normalizeFeatureFlags,
  onPortalEvent,
  parseSafeRouteFromLocation,
  readSecureStorageJson,
  readUiPreferences,
  recordClientTelemetryError,
  recordPwaInstallDismiss,
  removeStorageKey,
  resolvePortalRouteId,
  sanitizeAvatarUrl,
  sanitizePlainText,
  sanitizeThreadIdParam,
  saveActiveSessionRoute,
  savePendingForumThreadId,
  savePendingPostLoginRoute,
  scrubAuthCallbackHash,
  verifyAuthorizedAdmin,
  writeSecureStorageJson,
} from './utils/portalUtils';
import AmbientBackground from './components/AmbientBackground';
import Navbar from './components/Navbar';
import Beranda from './pages/Beranda';
import Login from './pages/Login';
import Modal from './components/Modal';
import ConfirmModal from './components/ConfirmModal';
import AlertToast from './components/AlertToast';
import {
  Home,
  Calendar,
  CheckSquare,
  MessageSquare,
  Tent,
  UserCircle2,
  ShieldCheck,
  WifiOff,
  Wifi,
  LogIn,
  UserPlus,
  BookOpen,
  Users,
  Dices,
  GraduationCap,
  Search,
  ArrowUp,
  ArrowUpRight,
  RotateCcw,
  AlertTriangle,
  Lock,
  LogOut,
  X,
  CornerDownLeft,
  Sun,
  Moon,
  PenSquare,
  Download,
  Share,
  PlusSquare,
  Loader2,
  RefreshCw,
} from 'lucide-react';

const Jadwal = lazy(() => import('./pages/Jadwal'));
const Tugas = lazy(() => import('./pages/Tugas'));
const Matkul = lazy(() => import('./pages/Matkul'));
const Anggota = lazy(() => import('./pages/Anggota'));
const Randomizer = lazy(() => import('./pages/Randomizer'));
const Kegiatan = lazy(() => import('./pages/Kegiatan'));
const Forum = lazy(() => import('./pages/Forum'));
const Profil = lazy(() => import('./pages/Profil'));
const AdminPanel = lazy(() => import('./pages/AdminPanel'));

const ADMIN_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);
const AUTH_STORAGE_KEY = 'sifp013-supabase-auth';
const THEME_STORAGE_KEY = 'portal_theme_v1';
const PROFILE_CACHE_KEY = 'sifp013_profil_mhs_v1';
const AUTH_META_CACHE_KEY = 'sifp013_auth_meta_v1';
const GLOBAL_CACHE_KEY = 'sifp013_portal_global_v2';
const PENDING_QUICK_MODAL_KEY = 'sifp013_pending_quick_modal';
const PWA_PROMPT_DELAY_MS = 12000;
const PWA_PROMPT_SCROLL_RATIO = 0.35;
const PTR_THRESHOLD_PX = 72;
const PTR_COOLDOWN_MS = 3000;
const FORUM_CACHE_KEY_V3 = 'sifp013_forum_cache_v3';
const FORUM_CACHE_KEYS = [
  'sifp013_forum_cache_v3',
  'sifp013_forum_cache_v2',
  'sifp013_forum_cache_v1',
  'sifp013_forum_hot_cache_v3',
  'sifp013_forum_hot_cache_v2',
];
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const IDLE_WARNING_MS = 28 * 60 * 1000;
const SCROLL_RING_CIRCUMFERENCE = 2 * Math.PI * 18;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const READING_BAR_ROUTES = new Set(['beranda', 'forum', 'kegiatan', 'tugas', 'jadwal']);

const EMPTY_ADMIN_ACCESS = {
  loading: false,
  hasAdminAccess: false,
  isSuperAdmin: false,
  isPengurusKelas: false,
  isPanitiaMakrab: false,
  assignedEvents: [],
  permissions: [],
  rolesList: [],
  label: '',
};

function clearForumCacheStorage() {
  for (let i = 0; i < FORUM_CACHE_KEYS.length; i += 1) {
    removeStorageKey(FORUM_CACHE_KEYS[i]);
  }
}

function isStandaloneMode() {
  if (typeof window === 'undefined') return false;
  try {
    return (
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.navigator?.standalone === true
    );
  } catch {
    return false;
  }
}

function isIosSafariBrowser() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = String(navigator.userAgent || '');
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIos) return false;
  const isOtherBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua);
  return /Safari/i.test(ua) && !isOtherBrowser;
}

function clearSwUserCachesSafe() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    navigator.serviceWorker.controller?.postMessage({ type: 'CLEAR_USER_CACHES' });
  } catch {
    // Abaikan jika SW belum aktif
  }
}

function clearAppBadgeSafe() {
  if (typeof navigator === 'undefined') return;
  try {
    if (typeof navigator.clearAppBadge === 'function') {
      navigator.clearAppBadge().catch(() => {});
    }
  } catch {
    // Abaikan bila tidak didukung
  }
}

function resolveInitialTheme() {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Abaikan bila localStorage dibatasi
  }
  if (document.documentElement.classList.contains('dark')) return 'dark';
  if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  return 'light';
}

function applyThemeToDocument(theme) {
  if (typeof document === 'undefined') return;
  const isDark = theme === 'dark';
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;

  const metaColor = isDark ? '#050914' : '#E8F0FA';
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  metas.forEach((meta) => {
    if (!meta.hasAttribute('media')) {
      meta.setAttribute('content', metaColor);
    }
  });
}

function upsertHeadMeta(name, content) {
  if (typeof document === 'undefined' || !name) return;
  let el = document.head.querySelector(`meta[name="${name}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute('name', name);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonicalLink(href) {
  if (typeof document === 'undefined' || !href) return;
  let el = document.head.querySelector('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function syncPublicWebsiteJsonLd({ enabled, kodeKelas, description, canonicalUrl }) {
  if (typeof document === 'undefined') return;
  const scriptId = 'portal-jsonld-website';
  let el = document.getElementById(scriptId);

  if (!el) {
    const existingScripts = document.head.querySelectorAll('script[type="application/ld+json"]');
    for (let i = 0; i < existingScripts.length; i += 1) {
      const candidate = existingScripts[i];
      if (candidate.id) continue;
      const body = String(candidate.textContent || '');
      if (body.includes('"@type"') && body.includes('WebSite')) {
        candidate.id = scriptId;
        el = candidate;
        break;
      }
    }
  }

  if (!enabled) {
    if (el) el.remove();
    return;
  }

  const payload = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: `Portal Kelas ${kodeKelas}`,
    alternateName: `Portal ${PORTAL_IDENTITY.classSuffix}`,
    description,
    url: canonicalUrl,
    inLanguage: 'id-ID',
  };

  if (!el) {
    el = document.createElement('script');
    el.id = scriptId;
    el.type = 'application/ld+json';
    document.head.appendChild(el);
  }
  el.textContent = JSON.stringify(payload);
}

function readCachedFiturFlags() {
  const globalSnap = readSecureStorageJson(GLOBAL_CACHE_KEY, null);
  return normalizeFeatureFlags(globalSnap?.fiturKelas);
}

function readCachedForumThreadsForPalette() {
  const raw = readSecureStorageJson(FORUM_CACHE_KEY_V3, null);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.threads)) return [];
  return raw.threads
    .filter((t) => t && typeof t === 'object' && !t.is_mention_only && t.id && t.judul)
    .slice(0, 40)
    .map((t) => ({
      id: String(t.id),
      judul: sanitizePlainText(t.judul, { maxLen: 120 }),
      kategori: sanitizePlainText(t.kategori || 'Diskusi', { maxLen: 36 }),
      matkul: sanitizePlainText(t.matkul || '', { maxLen: 80 }),
    }))
    .filter((t) => Boolean(t.judul));
}

function sanitizeCachedProfile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    id: raw.id ?? null,
    no: raw.no ?? null,
    nim: sanitizePlainText(raw.nim, { maxLen: 32 }),
    nama: sanitizePlainText(raw.nama, { maxLen: 120 }),
    userId: typeof raw.userId === 'string' ? sanitizePlainText(raw.userId, { maxLen: 64 }) : null,
    username: sanitizePlainText(raw.username, { maxLen: 60 }),
    nickname: sanitizePlainText(raw.nickname, { maxLen: 60 }),
    email: normalizeEmail(raw.email),
    avatar_url: raw.avatar_url ? sanitizeAvatarUrl(raw.avatar_url) : '',
    ...(raw.jabatan !== undefined
      ? { jabatan: sanitizePlainText(raw.jabatan, { maxLen: 80 }) }
      : {}),
  };
}

function sanitizeCachedAuthMeta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return {
    nickname: sanitizePlainText(raw.nickname || raw.username || '', { maxLen: 60 }),
    avatar_url: raw.avatar_url ? sanitizeAvatarUrl(raw.avatar_url) : '',
    account_type: sanitizePlainText(raw.account_type || 'internal', { maxLen: 24 }) || 'internal',
  };
}

function isEditableElement(el) {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select' || el.isContentEditable) return true;
  if (tag === 'input') {
    const type = String(el.getAttribute('type') || 'text').toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(
      type
    );
  }
  return false;
}

/**
 * Deteksi naiknya keyboard virtual pada perangkat mobile (< 768px)
 * agar Mobile Capsule Dock, Install Banner, dan Scroll-to-Top disembunyikan sementara.
 */
function useVirtualKeyboardOpen() {
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const baselineHeightRef = { current: window.innerHeight };

    const evaluate = () => {
      if (window.innerWidth >= 768) {
        setKeyboardOpen(false);
        return;
      }

      const vv = window.visualViewport;
      const vpHeight = vv ? vv.height : window.innerHeight;
      if (vpHeight > baselineHeightRef.current) {
        baselineHeightRef.current = vpHeight;
      }

      const shrunkByKeyboard = baselineHeightRef.current - vpHeight > 140;
      const activeEl = document.activeElement;
      const focusedNonModalInput =
        isEditableElement(activeEl) && !activeEl.closest('[data-portal-modal="true"]');

      setKeyboardOpen(Boolean(shrunkByKeyboard || focusedNonModalInput));
    };

    const handleResize = createThrottledFn(evaluate, 80);
    const handleFocusIn = () => window.setTimeout(evaluate, 60);
    const handleFocusOut = () => window.setTimeout(evaluate, 120);

    window.visualViewport?.addEventListener('resize', handleResize);
    window.addEventListener('resize', handleResize, { passive: true });
    document.addEventListener('focusin', handleFocusIn, { passive: true });
    document.addEventListener('focusout', handleFocusOut, { passive: true });

    return () => {
      handleResize.cancel();
      window.visualViewport?.removeEventListener('resize', handleResize);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
    };
  }, []);

  return keyboardOpen;
}

function RouteVerifyingFallback({ label = 'Memverifikasi...' }) {
  return (
    <div className="min-h-[calc(100dvh-140px)] flex items-center justify-center py-20 animate-fade-in">
      <div className="surface-widget px-6 py-4 rounded-2xl text-sm font-bold text-[var(--text-primary)] flex items-center gap-3">
        <span className="w-2.5 h-2.5 rounded-full bg-[var(--accent-royal)] animate-pulse" />
        <span>{label}</span>
      </div>
    </div>
  );
}

function HttpStatusView({ code = '403', title, message, onGoHome }) {
  return (
    <div
      role="alert"
      className="surface-widget rounded-2xl p-6 sm:p-8 text-center max-w-md mx-auto my-10 space-y-4 animate-fade-in"
    >
      <div className="w-12 h-12 rounded-2xl badge-danger flex items-center justify-center mx-auto">
        <Lock className="w-6 h-6" />
      </div>
      <div className="space-y-1.5">
        <span className="badge-danger text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full tabular-nums">
          {code}
        </span>
        <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
          {title}
        </h2>
        <p className="text-xs sm:text-sm text-[var(--text-secondary)]">{message}</p>
      </div>
      <div className="pt-1">
        <button
          type="button"
          onClick={onGoHome}
          className="btn-primary tactile-btn min-h-[42px] px-4 py-2 text-xs rounded-full"
        >
          <Home className="w-3.5 h-3.5" />
          <span>Kembali ke Beranda</span>
        </button>
      </div>
    </div>
  );
}

function TabFallback() {
  return (
    <div className="min-h-[calc(100dvh-140px)] space-y-4 animate-fade-in" aria-hidden="true">
      <div className="surface-widget rounded-2xl p-5 sm:p-6 space-y-3">
        <div className="h-5 w-44 rounded-lg skeleton-shimmer" />
        <div className="h-3.5 w-72 max-w-full rounded skeleton-shimmer" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="surface-widget rounded-2xl p-5 space-y-3">
          <div className="h-4 w-36 rounded skeleton-shimmer" />
          <div className="h-14 w-full rounded-xl skeleton-shimmer" />
        </div>
        <div className="surface-widget rounded-2xl p-5 space-y-3">
          <div className="h-4 w-36 rounded skeleton-shimmer" />
          <div className="h-14 w-full rounded-xl skeleton-shimmer" />
        </div>
      </div>
    </div>
  );
}

class PortalErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error) {
    recordClientTelemetryError('error-boundary', error);
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="surface-widget rounded-2xl p-6 sm:p-8 text-center max-w-md mx-auto my-10 space-y-4 animate-fade-in"
        >
          <div className="w-12 h-12 rounded-2xl badge-danger flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
              Halaman Gagal Dimuat
            </h2>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
              Coba muat ulang bagian ini atau kembali ke Beranda.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false })}
              className="btn-primary tactile-btn min-h-[42px] px-4 py-2 text-xs"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Muat Ulang Bagian Ini</span>
            </button>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false });
                this.props.onGoHome?.();
              }}
              className="btn-ghost min-h-[42px] px-4 py-2 text-xs"
            >
              <Home className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
              <span>Beranda</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

function CommandPalette({
  isOpen,
  onClose,
  isSuperAdmin,
  hasAdminAccess,
  adminLabel,
  isGuest,
  forumEnabled = true,
  theme = 'light',
  matkulList = [],
  activeTugasList = [],
  onToggleTheme,
  onSelectTab,
  onOpenJadwalQuick,
  onOpenThread,
  onCreateForumPost,
  onLogout,
  prefetchTab,
}) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const previousFocusRef = useRef(null);

  const cachedThreads = useMemo(() => {
    if (!isOpen || isGuest || (!forumEnabled && !isSuperAdmin)) return [];
    return readCachedForumThreadsForPalette();
  }, [isOpen, isGuest, forumEnabled, isSuperAdmin]);

  const baseItems = useMemo(() => {
    const list = [
      {
        id: 'nav-beranda',
        group: 'Navigasi',
        title: 'Beranda',
        subtitle: 'Jadwal, tugas & pengumuman',
        keywords: 'home dashboard jadwal tugas pengumuman online',
        icon: Home,
        tabId: 'beranda',
        action: () => onSelectTab('beranda'),
      },
      {
        id: 'act-open-jadwal',
        group: 'Perintah',
        title: 'Jadwal',
        subtitle: 'Jadwal & ruang kuliah',
        keywords: 'jadwal kuliah hari ini besok ruang dosen senin selasa rabu kamis jumat sabtu',
        icon: Calendar,
        tabId: isSuperAdmin ? 'jadwal' : 'beranda',
        action: () => (isSuperAdmin ? onSelectTab('jadwal') : onOpenJadwalQuick?.()),
      },
    ];

    if (!isGuest && (forumEnabled || isSuperAdmin)) {
      list.push(
        {
          id: 'nav-forum',
          group: 'Navigasi',
          title: 'Forum',
          subtitle: 'Diskusi kelas',
          keywords: 'diskusi tanya jawab thread komentar chat anonim mention',
          icon: MessageSquare,
          tabId: 'forum',
          action: () => onSelectTab('forum'),
        },
        {
          id: 'act-new-post',
          group: 'Perintah',
          title: 'Post Baru',
          subtitle: 'Tulis diskusi di Forum',
          keywords: 'buat post baru tulis diskusi tanya forum',
          icon: PenSquare,
          tabId: 'forum',
          action: () => onCreateForumPost?.(),
        }
      );
    }

    if (isSuperAdmin) {
      list.push(
        {
          id: 'nav-tugas',
          group: 'Kelola',
          title: 'Tugas',
          subtitle: 'Daftar & tenggat tugas',
          keywords: 'deadline mentari kumpul tugas pertemuan',
          icon: CheckSquare,
          tabId: 'tugas',
          action: () => onSelectTab('tugas'),
        },
        {
          id: 'nav-matkul',
          group: 'Kelola',
          title: 'Mata Kuliah',
          subtitle: 'Matkul, modul & dosen',
          keywords: 'sks kurikulum semester dosen pengampu modul',
          icon: BookOpen,
          tabId: 'matkul',
          action: () => onSelectTab('matkul'),
        },
        {
          id: 'nav-anggota',
          group: 'Kelola',
          title: 'Mahasiswa',
          subtitle: 'Direktori NIM & anggota',
          keywords: 'nim anggota mahasiswa direktori',
          icon: Users,
          tabId: 'anggota',
          action: () => onSelectTab('anggota'),
        },
        {
          id: 'nav-randomizer',
          group: 'Kelola',
          title: 'Acak Kelompok',
          subtitle: 'Pembagian kelompok',
          keywords: 'randomizer bagi kelompok tim presentasi',
          icon: Dices,
          tabId: 'randomizer',
          action: () => onSelectTab('randomizer'),
        },
        {
          id: 'nav-kegiatan',
          group: 'Kelola',
          title: 'Kegiatan',
          subtitle: 'Agenda & event kelas',
          keywords: 'makrab event agenda acara',
          icon: Tent,
          tabId: 'kegiatan',
          action: () => onSelectTab('kegiatan'),
        }
      );
    }

    if (hasAdminAccess) {
      list.push({
        id: 'nav-admin-panel',
        group: 'Pengelola',
        title: isSuperAdmin ? 'Panel Admin' : adminLabel || 'Panel Pengurus',
        subtitle: 'Pengaturan kelas & peran',
        keywords: 'admin pengurus panitia bendahara sekretaris role pengaturan',
        icon: ShieldCheck,
        tabId: 'admin-panel',
        action: () => onSelectTab('admin-panel'),
      });
    }

    if (isGuest) {
      list.push(
        {
          id: 'nav-login',
          group: 'Akun',
          title: 'Masuk',
          subtitle: 'Akses anggota kelas',
          keywords: 'login sign in masuk forum',
          icon: LogIn,
          action: () => onSelectTab('login'),
        },
        {
          id: 'nav-register',
          group: 'Akun',
          title: 'Daftar',
          subtitle: 'Aktivasi NIM & email',
          keywords: 'register daftar sign up nim',
          icon: UserPlus,
          action: () => onSelectTab('register'),
        }
      );
    } else {
      list.push({
        id: 'nav-profil',
        group: 'Akun',
        title: 'Profil',
        subtitle: 'Nickname, foto & keamanan',
        keywords: 'akun avatar foto nickname password',
        icon: UserCircle2,
        tabId: 'profil',
        action: () => onSelectTab('profil'),
      });
    }

    list.push(
      {
        id: 'act-theme',
        group: 'Perintah',
        title: theme === 'dark' ? 'Mode Terang' : 'Mode Gelap',
        subtitle: 'Ubah tema portal',
        keywords: 'dark light tema gelap terang theme mode',
        icon: theme === 'dark' ? Sun : Moon,
        action: () => onToggleTheme?.(),
      },
      {
        id: 'ext-mentari',
        group: 'Kampus',
        title: 'Mentari UNPAM',
        subtitle: 'LMS & tugas kuliah',
        keywords: 'lms elearning kuliah online mentari unpam',
        icon: BookOpen,
        isExternal: true,
        action: () => window.open('https://mentari.unpam.ac.id/', '_blank', 'noopener,noreferrer'),
      },
      {
        id: 'ext-myunpam',
        group: 'Kampus',
        title: 'MyUNPAM',
        subtitle: 'SIAKAD, KRS & KHS',
        keywords: 'siakad krs khs nilai akademik myunpam',
        icon: GraduationCap,
        isExternal: true,
        action: () => window.open('https://my.unpam.ac.id/', '_blank', 'noopener,noreferrer'),
      }
    );

    if (!isGuest) {
      list.push({
        id: 'act-logout',
        group: 'Akun',
        title: 'Keluar',
        subtitle: 'Akhiri sesi',
        keywords: 'logout keluar sign out',
        icon: LogOut,
        isDanger: true,
        action: () => onLogout(),
      });
    }

    return list;
  }, [
    isSuperAdmin,
    hasAdminAccess,
    adminLabel,
    isGuest,
    forumEnabled,
    theme,
    onToggleTheme,
    onSelectTab,
    onOpenJadwalQuick,
    onCreateForumPost,
    onLogout,
  ]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return baseItems;

    const matchedBase = baseItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q)
    );

    const matchedTugas = (Array.isArray(activeTugasList) ? activeTugasList : [])
      .filter((t) => {
        const judul = String(t?.judul || '').toLowerCase();
        const matkul = String(t?.matkul || '').toLowerCase();
        return judul.includes(q) || matkul.includes(q);
      })
      .slice(0, 4)
      .map((t) => ({
        id: `tgs-${t.id}`,
        group: 'Tugas',
        title: sanitizePlainText(t.judul || 'Tugas', { maxLen: 100 }),
        subtitle: sanitizePlainText(t.matkul || 'Umum', { maxLen: 80 }),
        icon: CheckSquare,
        tabId: isSuperAdmin ? 'tugas' : 'beranda',
        action: () => onSelectTab(isSuperAdmin ? 'tugas' : 'beranda'),
      }));

    const matchedMatkul = (Array.isArray(matkulList) ? matkulList : [])
      .filter((m) => {
        const nama = String(m?.nama || '').toLowerCase();
        const dosen = String(m?.dosen || '').toLowerCase();
        return nama.includes(q) || dosen.includes(q);
      })
      .slice(0, 4)
      .map((m) => ({
        id: `mk-${m.id}`,
        group: 'Mata Kuliah',
        title: sanitizePlainText(m.nama || 'Mata Kuliah', { maxLen: 100 }),
        subtitle: sanitizePlainText(m.dosen || `Semester ${m.semester || ''}`, { maxLen: 100 }),
        icon: BookOpen,
        tabId: isSuperAdmin ? 'matkul' : 'beranda',
        action: () => (isSuperAdmin ? onSelectTab('matkul') : onOpenJadwalQuick?.()),
      }));

    const matchedThreads = cachedThreads
      .filter(
        (t) =>
          t.judul.toLowerCase().includes(q) ||
          t.kategori.toLowerCase().includes(q) ||
          t.matkul.toLowerCase().includes(q)
      )
      .slice(0, 4)
      .map((t) => ({
        id: `thr-${t.id}`,
        group: 'Diskusi',
        title: t.judul,
        subtitle: t.matkul ? `${t.kategori} • ${t.matkul}` : t.kategori,
        icon: MessageSquare,
        tabId: 'forum',
        action: () => onOpenThread?.(t.id),
      }));

    return [...matchedBase, ...matchedTugas, ...matchedMatkul, ...matchedThreads];
  }, [
    baseItems,
    activeTugasList,
    matkulList,
    cachedThreads,
    query,
    isSuperAdmin,
    onSelectTab,
    onOpenJadwalQuick,
    onOpenThread,
  ]);

  useEffect(() => {
    if (!isOpen) return undefined;
    setQuery('');
    setSelectedIndex(0);
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    const current = filteredItems[selectedIndex];
    if (current?.tabId) {
      prefetchTab?.(current.tabId);
    }
    const activeEl = listRef.current?.querySelector(`[data-cmd-idx="${selectedIndex}"]`);
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [filteredItems, selectedIndex, prefetchTab]);

  // Focus Trap & Navigasi Keyboard CommandPalette
  useEffect(() => {
    if (!isOpen) return undefined;

    const handleDocKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll(
          'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
        return;
      }

      if (filteredItems.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % filteredItems.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const chosen = filteredItems[selectedIndex];
        if (chosen) {
          onClose();
          chosen.action();
        }
      }
    };

    document.addEventListener('keydown', handleDocKeyDown);
    return () => document.removeEventListener('keydown', handleDocKeyDown);
  }, [isOpen, filteredItems, selectedIndex, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pencarian Cepat Portal"
      data-portal-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-50 portal-modal-backdrop flex items-end sm:items-start justify-center sm:pt-[13vh] p-0 sm:p-5 animate-fade-in"
    >
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        className="mobile-bottom-sheet sm:surface-overlay w-full max-w-xl sm:rounded-2xl overflow-hidden flex flex-col max-h-[85dvh] sm:max-h-[75dvh] animate-sheet-up sm:animate-card-enter"
      >
        <div aria-hidden="true" className="sheet-drag-handle sm:hidden" />

        <div
          aria-hidden="true"
          className="hidden sm:block h-[2.5px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8] shrink-0"
        />

        <div className="px-4 py-3 border-b border-[var(--border-widget)] flex items-center gap-2.5 shrink-0">
          <Search className="w-4 h-4 text-[var(--accent-cyan)] shrink-0" />
          <input
            ref={inputRef}
            type="search"
            inputMode="search"
            enterKeyHint="search"
            maxLength={80}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari halaman, tugas, matkul, atau diskusi..."
            aria-label="Cari di portal"
            className="w-full bg-transparent text-[var(--text-primary)] placeholder:text-[var(--text-muted)] text-base sm:text-sm font-medium focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              title="Kosongkan"
              aria-label="Kosongkan pencarian"
              className="w-10 h-10 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-colors duration-150 cursor-pointer shrink-0"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup pencarian"
            className="w-10 h-10 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-colors duration-150 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <span className="sr-only" aria-live="polite">
          {filteredItems.length} hasil ditemukan
        </span>

        <div
          ref={listRef}
          role="listbox"
          aria-label="Daftar hasil pencarian"
          className="flex-1 overflow-y-auto overscroll-contain p-2 space-y-1"
        >
          {filteredItems.length === 0 ? (
            <div className="py-10 px-4 text-center">
              <p className="text-xs sm:text-sm font-bold text-[var(--text-muted)]">
                Hasil tidak ditemukan.
              </p>
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const IconComp = item.icon;
              const isSelected = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-cmd-idx={idx}
                  onMouseEnter={() => {
                    setSelectedIndex(idx);
                    if (item.tabId) prefetchTab?.(item.tabId);
                  }}
                  onClick={() => {
                    onClose();
                    item.action();
                  }}
                  className={`w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-3 border transition-colors duration-150 cursor-pointer ${
                    isSelected
                      ? item.isDanger
                        ? 'badge-danger'
                        : 'bg-[var(--accent-royal-soft)] text-[var(--accent-royal)] border-[var(--accent-royal-border)]'
                      : 'border-transparent text-[var(--text-primary)] hover:bg-[var(--surface-sub)]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors duration-150 ${
                        item.isDanger
                          ? 'badge-danger'
                          : isSelected
                          ? 'badge-royal'
                          : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]'
                      }`}
                    >
                      <IconComp className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-xs sm:text-sm truncate">
                          {item.title}
                        </span>
                        <span className="badge-indigo text-[10px] font-bold px-1.5 py-0.2 rounded-md shrink-0">
                          {item.group}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                        {item.subtitle}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0 text-[var(--text-muted)]">
                    {item.isExternal ? (
                      <ArrowUpRight className="w-4 h-4" />
                    ) : (
                      <CornerDownLeft className="w-3.5 h-3.5" />
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

function AppShell({
  authReady,
  activeTab,
  setActiveTab,
  navigateToRoute,
  theme,
  onToggleTheme,
  profilMhs,
  authMeta,
  adminAccess,
  serverAdminVerified,
  isSuperAdmin,
  hasAdminAccess,
  isGuest,
  userEmail,
  userId,
  derivedManagerRoles,
  selectedForumThreadId,
  setSelectedForumThreadId,
  isOnline,
  showBackOnlineBanner,
  infoModal,
  closeModal,
  showModal,
  confirmModal,
  closeConfirm,
  showConfirm,
  showAlert,
  toasts,
  dismissAlert,
  dismissAllAlerts,
  handleLogout,
  onProfileUpdated,
  commandOpen,
  setCommandOpen,
  pwaInstallState,
  pwaBannerReady,
  pwaInstalling,
  pwaBannerExiting,
  iosGuideOpen,
  setIosGuideOpen,
  onTriggerPwaInstall,
  onDismissPwaBanner,
}) {
  const {
    aktifSmt = PORTAL_IDENTITY.activeSemester,
    matkulList = [],
    activeTugasList = [],
    prefetchTab,
    isFiturAktif,
  } = usePortalData() || {};
  const keyboardOpen = useVirtualKeyboardOpen();
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [ptrRefreshing, setPtrRefreshing] = useState(false);
  const [fabMenuOpen, setFabMenuOpen] = useState(false);
  const [hasExternalModalOpen, setHasExternalModalOpen] = useState(false);
  const initialTabRef = useRef(activeTab);
  const [hasSwitchedTab, setHasSwitchedTab] = useState(false);

  // Refs untuk Reading Progress Bar, Circular Scroll Ring & Pull-to-Refresh (0 React re-render)
  const readingBarRef = useRef(null);
  const scrollRingRef = useRef(null);
  const ptrIndicatorRef = useRef(null);
  const ptrLastRefreshRef = useRef(0);

  useEffect(() => {
    if (activeTab !== initialTabRef.current) {
      setHasSwitchedTab(true);
    }
  }, [activeTab]);

  // Koordinasi status FAB Speed Dial & modal halaman agar pop-up Install PWA tidak bertumpuk
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handleFabState = (e) => {
      setFabMenuOpen(Boolean(e?.detail?.open));
    };

    const syncExternalModal = () => {
      const activeModal = Boolean(
        document.querySelector(
          '[data-portal-modal="true"], [data-confirm-modal="true"], [data-avatar-lightbox="true"], [data-forum-lightbox="true"]'
        )
      );
      setHasExternalModalOpen(activeModal);
    };

    const observer =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(syncExternalModal)
        : null;

    if (observer && document.body) {
      observer.observe(document.body, { childList: true, subtree: false });
    }
    syncExternalModal();

    window.addEventListener('sifp013-fab-state', handleFabState);
    return () => {
      observer?.disconnect();
      window.removeEventListener('sifp013-fab-state', handleFabState);
    };
  }, []);

  const goRoute = navigateToRoute || setActiveTab;

  const forumEnabled =
    typeof isFiturAktif === 'function' ? isFiturAktif('modul_forum') : true;
  const externalRegEnabled =
    typeof isFiturAktif === 'function' ? isFiturAktif('verifikasi_nim_eksternal') : true;

  // Deteksi tampilan 403 Forbidden (user login tanpa izin mengakses rute pengelola)
  const isForbiddenView =
    authReady &&
    !isGuest &&
    !adminAccess.loading &&
    ((activeTab === 'admin-panel' && !hasAdminAccess) ||
      (ADMIN_ONLY_ROUTES.includes(activeTab) && !isSuperAdmin));

  // Penegakan sakelar fitur pendaftaran eksternal
  useEffect(() => {
    if (!authReady) return;
    if (activeTab === 'register-eksternal' && !externalRegEnabled) {
      showAlert(SAFE_ACCESS_DENIED_MESSAGES.ROUTE_UNAVAILABLE, 'warning');
      goRoute('login', { replace: true, silent: true });
    }
  }, [authReady, activeTab, externalRegEnabled, goRoute, showAlert]);

  // Idle Session Timeout (30 menit) dengan peringatan halus & opsi "Lanjutkan Sesi"
  useEffect(() => {
    if (!authReady || isGuest) return undefined;

    let warningTimer = null;
    let logoutTimer = null;

    const resetTimers = () => {
      if (warningTimer) clearTimeout(warningTimer);
      if (logoutTimer) clearTimeout(logoutTimer);

      warningTimer = setTimeout(() => {
        showAlert('Sesi berakhir 2 menit lagi.', 'warning', {
          duration: 15000,
          action: {
            label: 'Lanjutkan Sesi',
            onClick: () => {
              resetTimers();
              showAlert('Sesi diperpanjang.', 'sukses');
            },
          },
        });
      }, IDLE_WARNING_MS);

      logoutTimer = setTimeout(() => {
        handleLogout({ reason: 'idle' });
      }, IDLE_TIMEOUT_MS);
    };

    const handleActivity = createThrottledFn(resetTimers, 5000);
    const events = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];

    resetTimers();
    events.forEach((evt) => window.addEventListener(evt, handleActivity, { passive: true }));

    return () => {
      if (warningTimer) clearTimeout(warningTimer);
      if (logoutTimer) clearTimeout(logoutTimer);
      handleActivity.cancel();
      events.forEach((evt) => window.removeEventListener(evt, handleActivity));
    };
  }, [authReady, isGuest, handleLogout, showAlert]);

  // Sinkronisasi SEO dinamis (<title>, description, robots index/noindex, canonical, JSON-LD WebSite)
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);

  useEffect(() => {
    const seo = getRouteSeoMeta(activeTab, aktifSmt);
    const allowIndex = seo.indexable && !isForbiddenView;

    document.title = isForbiddenView ? `403 Akses Ditolak • ${kodeKelas}` : seo.title;
    upsertHeadMeta('description', seo.description);
    upsertHeadMeta('robots', allowIndex ? 'index, follow' : 'noindex, nofollow');
    upsertCanonicalLink(seo.canonicalUrl);
    syncPublicWebsiteJsonLd({
      enabled: allowIndex,
      kodeKelas,
      description: seo.description,
      canonicalUrl: seo.canonicalUrl,
    });
  }, [activeTab, aktifSmt, kodeKelas, isForbiddenView]);

  // Pintasan keyboard global Ctrl+K / Cmd+K (diam-diam aktif di background)
  useEffect(() => {
    const handleGlobalShortcut = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (confirmModal.isOpen || Boolean(infoModal)) return;
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalShortcut);
    return () => window.removeEventListener('keydown', handleGlobalShortcut);
  }, [confirmModal.isOpen, infoModal, setCommandOpen]);

  // Reading Progress Bar (2px) & Circular Scroll-to-Top Ring via rAF (0 React re-render)
  useEffect(() => {
    let rafId = null;
    let lastShown = false;

    const updateScrollMetrics = () => {
      rafId = null;
      const scrollTop = window.scrollY || 0;
      const docHeight = Math.max(
        1,
        (document.documentElement?.scrollHeight || 0) - window.innerHeight
      );
      const ratio = Math.min(1, Math.max(0, scrollTop / docHeight));

      if (readingBarRef.current) {
        readingBarRef.current.style.transform = `scaleX(${ratio.toFixed(4)})`;
        readingBarRef.current.style.opacity = scrollTop > 24 ? '1' : '0';
      }

      if (scrollRingRef.current) {
        const offset = SCROLL_RING_CIRCUMFERENCE * (1 - ratio);
        scrollRingRef.current.style.strokeDashoffset = `${offset.toFixed(2)}`;
      }

      const shouldShow = scrollTop > 420;
      if (shouldShow !== lastShown) {
        lastShown = shouldShow;
        setShowScrollTop(shouldShow);
      }
    };

    const handleScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(updateScrollMetrics);
      }
    };

    updateScrollMetrics();
    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('resize', handleScroll, { passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', handleScroll);
    };
  }, [activeTab]);

  // Pull-to-Refresh Elastis (khusus pointer: coarse, scrollY === 0, non-modal, 0 useState di touchmove)
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (!window.matchMedia?.('(pointer: coarse)').matches) return undefined;

    let startY = 0;
    let startX = 0;
    let pulling = false;
    let pullDist = 0;
    let resetTimer = null;

    const hideIndicator = () => {
      const el = ptrIndicatorRef.current;
      if (!el) return;
      el.classList.remove('ptr-indicator-dragging');
      el.style.transform = 'translate3d(-50%, -120%, 0)';
      el.style.opacity = '0';
    };

    const onTouchStart = (e) => {
      if (e.touches.length !== 1) return;
      if (window.scrollY > 2 || !isOnline) return;
      if (Date.now() - ptrLastRefreshRef.current < PTR_COOLDOWN_MS) return;
      if (
        document.querySelector('[data-portal-modal="true"], [data-confirm-modal="true"]') ||
        isEditableElement(document.activeElement)
      ) {
        return;
      }

      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      pulling = true;
      pullDist = 0;
    };

    const onTouchMove = (e) => {
      if (!pulling || e.touches.length !== 1) return;
      if (window.scrollY > 2) {
        pulling = false;
        hideIndicator();
        return;
      }

      const dy = e.touches[0].clientY - startY;
      const dx = Math.abs(e.touches[0].clientX - startX);
      if (dy <= 0 || dx > dy) {
        pullDist = 0;
        hideIndicator();
        return;
      }

      pullDist = Math.min(110, dy * 0.52);
      const el = ptrIndicatorRef.current;
      if (el && pullDist > 12) {
        el.classList.add('ptr-indicator-dragging');
        const progress = Math.min(1, pullDist / PTR_THRESHOLD_PX);
        el.style.transform = `translate3d(-50%, ${Math.round(pullDist - 24)}px, 0)`;
        el.style.opacity = `${progress.toFixed(2)}`;
      }
    };

    const onTouchEnd = () => {
      if (!pulling) return;
      pulling = false;

      if (pullDist >= PTR_THRESHOLD_PX) {
        ptrLastRefreshRef.current = Date.now();
        setPtrRefreshing(true);
        const el = ptrIndicatorRef.current;
        if (el) {
          el.classList.remove('ptr-indicator-dragging');
          el.style.transform = 'translate3d(-50%, 14px, 0)';
          el.style.opacity = '1';
        }

        emitPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED);
        emitPortalEvent(PORTAL_EVENTS.JADWAL_UPDATED);
        emitPortalEvent(PORTAL_EVENTS.TUGAS_UPDATED);
        emitPortalEvent(PORTAL_EVENTS.FORUM_UPDATED);
        emitPortalEvent(PORTAL_EVENTS.KALENDER_UPDATED);
        window.dispatchEvent(new CustomEvent('sifp013-pull-refresh', { detail: { activeTab } }));

        if (resetTimer) window.clearTimeout(resetTimer);
        resetTimer = window.setTimeout(() => {
          setPtrRefreshing(false);
          hideIndicator();
        }, 700);
      } else {
        hideIndicator();
      }
      pullDist = 0;
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      if (resetTimer) window.clearTimeout(resetTimer);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [activeTab, isOnline]);

  const handleRequireLogin = useCallback(
    (sourceRoute, reason, threadId = null) => {
      const targetRoute = resolvePortalRouteId(sourceRoute);
      if (targetRoute && targetRoute !== 'beranda') {
        savePendingPostLoginRoute(targetRoute);
      }
      const pendingThread = sanitizeThreadIdParam(
        threadId || (targetRoute === 'forum' ? selectedForumThreadId : null)
      );
      if (pendingThread) {
        savePendingForumThreadId(pendingThread);
      }
      if (reason) {
        showAlert(reason, 'info');
      }
      goRoute('login', { silent: true });
    },
    [selectedForumThreadId, showAlert, goRoute]
  );

  const handleOpenThreadFromHome = useCallback(
    (threadId) => {
      const safeId = sanitizeThreadIdParam(String(threadId || ''));
      if (isGuest) {
        handleRequireLogin('forum', 'Masuk untuk membuka forum.', safeId);
        return;
      }
      if (!forumEnabled && !isSuperAdmin) {
        showAlert('Forum sedang nonaktif.', 'warning');
        return;
      }
      if (safeId) setSelectedForumThreadId(safeId);
      goRoute('forum', { threadId: safeId });
    },
    [
      isGuest,
      handleRequireLogin,
      forumEnabled,
      isSuperAdmin,
      showAlert,
      setSelectedForumThreadId,
      goRoute,
    ]
  );

  const handleOpenJadwalQuick = useCallback(() => {
    if (isSuperAdmin) {
      goRoute('jadwal');
      return;
    }
    const detail = { type: 'jadwal', hari: 'Semua', ts: Date.now() };
    try {
      sessionStorage.setItem(PENDING_QUICK_MODAL_KEY, JSON.stringify(detail));
    } catch {
      // Abaikan jika sessionStorage dibatasi
    }
    goRoute('beranda');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('sifp013-open-quick-modal', { detail }));
    }
  }, [goRoute, isSuperAdmin]);

  const handleCreateForumPost = useCallback(() => {
    if (isGuest) {
      handleRequireLogin('forum', 'Masuk untuk membuat diskusi.');
      return;
    }
    if (!forumEnabled && !isSuperAdmin) {
      showAlert('Forum sedang nonaktif.', 'warning');
      return;
    }
    goRoute('forum');
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('sifp013-forum-open-composer'));
    }, 120);
  }, [isGuest, handleRequireLogin, forumEnabled, isSuperAdmin, showAlert, goRoute]);

  const renderBeranda = () => (
    <Beranda
      userEmail={userEmail}
      userId={userId}
      isAdmin={isSuperAdmin}
      profilMhs={profilMhs}
      authMeta={authMeta}
      setActiveTab={goRoute}
      onOpenThread={handleOpenThreadFromHome}
      showConfirm={showConfirm}
      showAlert={showAlert}
      showModal={showModal}
    />
  );

  const renderForbidden = () => (
    <HttpStatusView
      code="403"
      title="Akses Ditolak"
      message={SAFE_ACCESS_DENIED_MESSAGES.FORBIDDEN}
      onGoHome={() => goRoute('beranda', { replace: true })}
    />
  );

  const renderContent = () => {
    const routeCfg = PORTAL_ROUTE_CONFIG[activeTab] || PORTAL_ROUTE_CONFIG.beranda;

    if (!authReady && (routeCfg.access !== 'public' || activeTab === 'forum')) {
      return <RouteVerifyingFallback label="Memverifikasi sesi..." />;
    }

    if (
      authReady &&
      !isGuest &&
      adminAccess.loading &&
      (routeCfg.access === 'admin-access' || routeCfg.access === 'super-admin')
    ) {
      return <RouteVerifyingFallback label="Memverifikasi akses..." />;
    }

    if (isForbiddenView) {
      return renderForbidden();
    }

    if (
      ((activeTab === 'admin-panel' && hasAdminAccess) ||
        (ADMIN_ONLY_ROUTES.includes(activeTab) && isSuperAdmin)) &&
      !serverAdminVerified
    ) {
      return <RouteVerifyingFallback label="Memverifikasi izin..." />;
    }

    switch (activeTab) {
      case 'beranda':
        return renderBeranda();
      case 'login':
      case 'register':
      case 'register-eksternal':
        if (!isGuest) {
          return <RouteVerifyingFallback label="Mengalihkan..." />;
        }
        return (
          <Login
            initialMode={
              activeTab === 'register-eksternal' && !externalRegEnabled ? 'login' : activeTab
            }
            theme={theme}
            onToggleTheme={onToggleTheme}
            onBackHome={() => goRoute('beranda')}
            onModeChange={(nextMode) => goRoute(nextMode, { replace: true, silent: true })}
            onLoginSuccess={() => {
              const pendingTarget = consumePendingPostLoginRoute();
              const pendingThread = consumePendingForumThreadId();
              if (pendingThread) {
                setSelectedForumThreadId(pendingThread);
              }
              goRoute(pendingTarget || (pendingThread ? 'forum' : 'beranda'), {
                replace: true,
                silent: true,
                threadId: pendingThread,
              });
              showAlert('Berhasil masuk.', 'sukses');
            }}
          />
        );
      case 'jadwal':
        return isSuperAdmin ? (
          <Suspense fallback={<TabFallback />}>
            <Jadwal isAdmin={isSuperAdmin} showConfirm={showConfirm} showAlert={showAlert} />
          </Suspense>
        ) : (
          renderForbidden()
        );
      case 'tugas':
        return isSuperAdmin ? (
          <Suspense fallback={<TabFallback />}>
            <Tugas
              userEmail={userEmail}
              userId={userId}
              isAdmin={isSuperAdmin}
              showConfirm={showConfirm}
              showAlert={showAlert}
            />
          </Suspense>
        ) : (
          renderForbidden()
        );
      case 'matkul':
        return isSuperAdmin ? (
          <Suspense fallback={<TabFallback />}>
            <Matkul isAdmin={isSuperAdmin} showConfirm={showConfirm} showAlert={showAlert} />
          </Suspense>
        ) : (
          renderForbidden()
        );
      case 'anggota':
        return isSuperAdmin ? (
          <Suspense fallback={<TabFallback />}>
            <Anggota isAdmin={isSuperAdmin} showConfirm={showConfirm} showAlert={showAlert} />
          </Suspense>
        ) : (
          renderForbidden()
        );
      case 'randomizer':
        return isSuperAdmin ? (
          <Suspense fallback={<TabFallback />}>
            <Randomizer isAdmin={isSuperAdmin} showConfirm={showConfirm} showAlert={showAlert} />
          </Suspense>
        ) : (
          renderForbidden()
        );
      case 'kegiatan':
        return isSuperAdmin ? (
          <Suspense fallback={<TabFallback />}>
            <Kegiatan showConfirm={showConfirm} showAlert={showAlert} />
          </Suspense>
        ) : (
          renderForbidden()
        );
      case 'forum':
        if (isGuest) {
          return (
            <div className="surface-widget rounded-2xl p-6 sm:p-8 text-center max-w-md mx-auto my-10 space-y-4 animate-fade-in">
              <div className="w-12 h-12 rounded-2xl badge-royal flex items-center justify-center mx-auto">
                <Lock className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
                  Forum Terkunci
                </h2>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                  Masuk untuk mengakses forum kelas.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => handleRequireLogin('forum')}
                  className="btn-primary tactile-btn min-h-[42px] px-4 py-2 text-xs rounded-full"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Masuk</span>
                </button>
                <button
                  type="button"
                  onClick={() => goRoute('beranda')}
                  className="btn-ghost min-h-[42px] px-4 py-2 text-xs rounded-full"
                >
                  <Home className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                  <span>Beranda</span>
                </button>
              </div>
            </div>
          );
        }
        if (!forumEnabled && !isSuperAdmin) {
          return (
            <div className="surface-widget rounded-2xl p-6 sm:p-8 text-center max-w-md mx-auto my-10 space-y-4 animate-fade-in">
              <div className="w-12 h-12 rounded-2xl badge-warning flex items-center justify-center mx-auto">
                <Lock className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
                  Forum Nonaktif
                </h2>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                  Forum ditutup sementara oleh Admin.
                </p>
              </div>
              <button
                type="button"
                onClick={() => goRoute('beranda')}
                className="btn-primary tactile-btn min-h-[42px] px-4 py-2 text-xs"
              >
                <Home className="w-3.5 h-3.5" />
                <span>Beranda</span>
              </button>
            </div>
          );
        }
        return (
          <Suspense fallback={<TabFallback />}>
            <Forum
              userEmail={userEmail}
              isAdmin={isSuperAdmin}
              focusedThreadId={selectedForumThreadId}
              onClearFocusedThread={() => {
                setSelectedForumThreadId(null);
                if (
                  typeof window !== 'undefined' &&
                  (window.location.search.includes('thread=') ||
                    window.location.hash.includes('thread='))
                ) {
                  window.history.replaceState({ route: 'forum' }, '', '/forum');
                }
              }}
              requireLogin={handleRequireLogin}
              showConfirm={showConfirm}
              showAlert={showAlert}
            />
          </Suspense>
        );
      case 'profil':
        if (isGuest) {
          return <RouteVerifyingFallback label="Mengalihkan..." />;
        }
        return (
          <Suspense fallback={<TabFallback />}>
            <Profil
              userEmail={userEmail}
              userId={userId}
              isAdmin={isSuperAdmin}
              profilMhs={profilMhs}
              showConfirm={showConfirm}
              showAlert={showAlert}
              onProfileUpdated={onProfileUpdated}
              onLogout={handleLogout}
            />
          </Suspense>
        );
      case 'admin-panel':
        if (!hasAdminAccess) {
          return renderForbidden();
        }
        return (
          <Suspense fallback={<TabFallback />}>
            <AdminPanel
              adminAccess={adminAccess}
              userEmail={userEmail}
              userId={userId}
              isAdmin={isSuperAdmin}
              userRoles={derivedManagerRoles}
              showConfirm={showConfirm}
              showAlert={showAlert}
            />
          </Suspense>
        );
      default:
        return renderBeranda();
    }
  };

  const canAccessForum = !isGuest && (forumEnabled || isSuperAdmin);
  const isAuthPage = ['login', 'register', 'register-eksternal'].includes(activeTab);
  const isAdminPanelPage = activeTab === 'admin-panel';
  const showReadingBar = READING_BAR_ROUTES.has(activeTab) && !isForbiddenView;

  // Morphing Mobile Dock (Non-Admin) vs Legacy Docked Bottom Nav (Admin / Pengurus)
  const useFloatingMobileDock = !hasAdminAccess;

  const bottomNavItems = isSuperAdmin
    ? [
        { id: 'beranda', label: 'Beranda', icon: Home },
        { id: 'jadwal', label: 'Jadwal', icon: Calendar },
        { id: 'tugas', label: 'Tugas', icon: CheckSquare },
        { id: 'forum', label: 'Forum', icon: MessageSquare },
        { id: 'kegiatan', label: 'Kegiatan', icon: Tent },
      ]
    : hasAdminAccess
    ? [
        { id: 'beranda', label: 'Beranda', icon: Home },
        ...(canAccessForum ? [{ id: 'forum', label: 'Forum', icon: MessageSquare }] : []),
        { id: 'admin-panel', label: 'Panel', icon: ShieldCheck },
        { id: 'profil', label: 'Profil', icon: UserCircle2 },
      ]
    : isGuest
    ? [
        { id: 'beranda', label: 'Beranda', icon: Home },
        { id: 'forum', label: 'Forum', icon: Lock, locked: true },
        { id: 'search', label: 'Cari', icon: Search, isSearch: true },
        { id: 'login', label: 'Masuk', icon: LogIn },
      ]
    : [
        { id: 'beranda', label: 'Beranda', icon: Home },
        ...(canAccessForum ? [{ id: 'forum', label: 'Forum', icon: MessageSquare }] : []),
        { id: 'search', label: 'Cari', icon: Search, isSearch: true },
        { id: 'profil', label: 'Profil', icon: UserCircle2 },
      ];

  const activeDockIndex = bottomNavItems.findIndex((item) =>
    item.isSearch
      ? commandOpen
      : item.id === 'login'
      ? ['login', 'register', 'register-eksternal'].includes(activeTab)
      : activeTab === item.id
  );

  const bottomGridClass =
    bottomNavItems.length === 5
      ? 'grid-cols-5'
      : bottomNavItems.length === 4
      ? 'grid-cols-4'
      : bottomNavItems.length === 3
      ? 'grid-cols-3'
      : 'grid-cols-2';

  const pageTransitionKey = isAuthPage ? 'auth' : isForbiddenView ? 'forbidden' : activeTab;

  const footerRoleLabel = isSuperAdmin
    ? 'Peran: Administrator'
    : hasAdminAccess
    ? `Peran: ${adminAccess.label || 'Pengurus'}`
    : isGuest
    ? 'Mode Tamu'
    : 'Peran: Mahasiswa';

  const hasAnyModalOpen =
    commandOpen ||
    Boolean(infoModal) ||
    confirmModal.isOpen ||
    iosGuideOpen ||
    hasExternalModalOpen;

  const showInstallBanner =
    pwaBannerReady &&
    !isAuthPage &&
    !isAdminPanelPage &&
    !isForbiddenView &&
    !keyboardOpen &&
    !fabMenuOpen &&
    !hasAnyModalOpen &&
    !pwaInstallState.isInstalled &&
    !pwaInstallState.dismissed &&
    (pwaInstallState.canInstall || pwaInstallState.isIosSafari);

  return (
    <div className={`portal-shell ${isAuthPage ? '' : 'pb-safe-dock'}`}>
      {/* Tautan Aksesibilitas Skip-to-Content (muncul saat fokus keyboard) */}
      <a href="#main-content" className="skip-to-content">
        Lewati ke konten utama
      </a>

      {/* Lapisan Latar Beranimasi Global (fixed inset-0 z-0) */}
      <AmbientBackground />

      {/* Indikator Pull-to-Refresh Elastis (khusus perangkat sentuh, z-[34]) */}
      <div ref={ptrIndicatorRef} aria-hidden="true" className="ptr-indicator">
        <div className="surface-overlay px-3.5 py-1.5 rounded-full flex items-center gap-2 text-xs font-bold text-[var(--accent-royal)]">
          <RefreshCw className={`w-3.5 h-3.5 ${ptrRefreshing ? 'animate-spin' : ''}`} />
          <span>{ptrRefreshing ? 'Memperbarui...' : 'Tarik untuk segarkan'}</span>
        </div>
      </div>

      {/* Reading Progress Bar Independen 2px (fixed top-0 z-[35]) */}
      {showReadingBar && (
        <div
          aria-hidden="true"
          className="fixed top-0 inset-x-0 h-[2px] z-[35] pointer-events-none overflow-hidden"
        >
          <div
            ref={readingBarRef}
            style={{ transform: 'scaleX(0)', opacity: 0 }}
            className="reading-progress-fill transition-opacity duration-200"
          />
        </div>
      )}

      {/* Lapisan Konten Utama (relative z-10) */}
      <div className="portal-content-layer">
        {/* Slim Offline / Online Banner (z-[28]) */}
        {!isOnline && (
          <div
            role="status"
            aria-live="polite"
            className="badge-warning border-x-0 border-t-0 text-xs font-bold px-4 py-1.5 pt-safe text-center flex items-center justify-center gap-2 sticky top-0 z-[28] animate-fade-in"
          >
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
            <span>Offline • Data tersimpan</span>
          </div>
        )}

        {isOnline && showBackOnlineBanner && (
          <div
            role="status"
            aria-live="polite"
            className="badge-success border-x-0 border-t-0 text-xs font-bold px-4 py-1.5 pt-safe text-center flex items-center justify-center gap-2 sticky top-0 z-[28] animate-fade-in"
          >
            <Wifi className="w-3.5 h-3.5 shrink-0" />
            <span>Kembali online</span>
          </div>
        )}

        {/* Sembunyikan Navbar Global secara sinkron sejak render pertama halaman Auth */}
        {!isAuthPage && (
          <Navbar
            activeTab={activeTab}
            setActiveTab={goRoute}
            navigateToRoute={goRoute}
            theme={theme}
            onToggleTheme={onToggleTheme}
            userEmail={userEmail}
            userId={userId}
            isAdmin={isSuperAdmin}
            profilMhs={profilMhs}
            authMeta={authMeta}
            hasAdminAccess={hasAdminAccess}
            onOpenLogin={() => goRoute('login')}
            onLogout={handleLogout}
            onOpenThread={handleOpenThreadFromHome}
            onOpenCommandPalette={() => setCommandOpen(true)}
          />
        )}

        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 px-safe py-5 sm:py-7 focus:outline-none"
        >
          <PortalErrorBoundary resetKey={pageTransitionKey} onGoHome={() => goRoute('beranda')}>
            <div
              key={pageTransitionKey}
              className={hasSwitchedTab ? 'portal-page-transition' : undefined}
            >
              {renderContent()}
            </div>
          </PortalErrorBoundary>
        </main>

        {/* Smart Pop-Up Install PWA (Kiri Bawah Desktop, Di Atas Mobile Dock, Delayed & Anti-Spam) */}
        {showInstallBanner && (
          <aside
            aria-label={`Pasang ${kodeKelas}`}
            className={`pwa-install-banner surface-overlay glow-rim-pwa rounded-2xl p-3 flex items-center gap-2.5 ${
              pwaBannerExiting ? 'pwa-install-exit' : 'pwa-install-enter'
            }`}
          >
            <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-[#38BDF8] to-[#2563EB] p-[1px] shrink-0">
              <div className="w-full h-full rounded-[11px] bg-[#0F172A] flex items-center justify-center font-black text-xs text-[#38BDF8]">
                SI
              </div>
            </div>

            <div className="flex-1 min-w-0">
              <p className="text-xs font-extrabold text-[var(--text-primary)] leading-tight">
                Pasang {kodeKelas}
              </p>
              <p className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                Buka cepat dari layar utama.
              </p>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={pwaInstalling}
                onClick={() => {
                  if (pwaInstallState.canInstall) {
                    onTriggerPwaInstall();
                  } else if (pwaInstallState.isIosSafari) {
                    setIosGuideOpen(true);
                  }
                }}
                className="btn-primary tactile-btn min-h-[38px] px-3 py-1.5 text-xs rounded-xl whitespace-nowrap"
              >
                {pwaInstalling ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>Pasang</span>
              </button>

              <button
                type="button"
                onClick={onDismissPwaBanner}
                aria-label="Tutup"
                className="w-9 h-9 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </aside>
        )}

        {/* Circular Scroll-to-Top (Kiri Bawah z-[36] — Bebas Tabrakan dengan Banner PWA & Keyboard) */}
        {!isAuthPage && showScrollTop && !keyboardOpen && (
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            aria-label="Kembali ke atas"
            title="Ke atas"
            className={`portal-floating-layer fab-adaptive fixed left-4 sm:left-6 z-[36] w-10 h-10 rounded-full hover:-translate-y-0.5 active:scale-95 flex items-center justify-center transition-transform duration-150 cursor-pointer animate-scale-fade ${
              showInstallBanner ? 'bottom-safe-fab-pwa' : 'bottom-safe-fab'
            }`}
          >
            <svg
              viewBox="0 0 40 40"
              className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none"
              aria-hidden="true"
            >
              <circle
                cx="20"
                cy="20"
                r="18"
                fill="none"
                stroke="currentColor"
                strokeOpacity="0.16"
                strokeWidth="2.2"
              />
              <circle
                ref={scrollRingRef}
                cx="20"
                cy="20"
                r="18"
                fill="none"
                stroke="var(--accent-royal)"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeDasharray={SCROLL_RING_CIRCUMFERENCE}
                strokeDashoffset={SCROLL_RING_CIRCUMFERENCE}
              />
            </svg>
            <ArrowUp className="w-4 h-4 relative z-10" />
          </button>
        )}

        {!isAuthPage && (
          <footer className="portal-footer-surface py-5 mt-12">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">
              <div className="text-center sm:text-left">
                <p className="font-extrabold text-[var(--text-primary)] text-sm tracking-wide">
                  PORTAL {kodeKelas}
                </p>
                <p className="text-[var(--text-muted)] mt-0.5">{PORTAL_IDENTITY.shortLabel}</p>
              </div>
              <p className="text-[var(--accent-cyan)] font-semibold">{footerRoleLabel}</p>
            </div>
          </footer>
        )}

        {/* Bottom Nav Mobile Adaptif (z-30): Morphing Capsule Dock + Tap Pill Glide non-admin vs Legacy Docked Nav admin */}
        {!isAuthPage && (
          <nav
            aria-label="Navigasi Mobile"
            className={
              useFloatingMobileDock
                ? `md:hidden fixed z-30 surface-overlay rounded-2xl mobile-dock-capsule ${
                    keyboardOpen ? 'mobile-dock-hidden' : ''
                  }`
                : `md:hidden fixed bottom-0 inset-x-0 z-30 surface-overlay border-x-0 border-b-0 pb-safe transition-transform duration-200 ${
                    keyboardOpen ? 'translate-y-full pointer-events-none' : ''
                  }`
            }
          >
            <div className={`relative grid ${bottomGridClass} h-[60px] px-1.5`}>
              {/* Tap Pill Glide untuk Floating Mobile Capsule Dock (GPU translate3d) */}
              {useFloatingMobileDock && activeDockIndex >= 0 && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-1.5 left-1.5 right-1.5"
                >
                  <div
                    style={{
                      width: `${100 / bottomNavItems.length}%`,
                      transform: `translate3d(${activeDockIndex * 100}%, 0, 0)`,
                    }}
                    className="h-full px-1 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
                  >
                    <div className="w-full h-full rounded-xl bg-[var(--accent-royal-soft)] border border-[var(--accent-royal-border)]" />
                  </div>
                </div>
              )}

              {bottomNavItems.map((item) => {
                const IconComp = item.icon;
                const active = item.isSearch
                  ? commandOpen
                  : item.id === 'login'
                  ? ['login', 'register', 'register-eksternal'].includes(activeTab)
                  : activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active && !item.isSearch ? 'page' : undefined}
                    onMouseEnter={() => !item.isSearch && !item.locked && prefetchTab?.(item.id)}
                    onTouchStart={() => !item.isSearch && !item.locked && prefetchTab?.(item.id)}
                    onClick={() => {
                      if (item.isSearch) {
                        setCommandOpen(true);
                      } else if (item.locked) {
                        handleRequireLogin('forum', 'Masuk untuk membuka forum.');
                      } else {
                        goRoute(item.id);
                      }
                    }}
                    className={`relative z-10 min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition-colors duration-150 active:scale-95 cursor-pointer ${
                      active
                        ? 'text-[var(--accent-royal)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span
                      className={`p-1 rounded-xl transition-transform duration-150 ${
                        !useFloatingMobileDock && active
                          ? 'bg-[var(--accent-royal-soft)] border border-[var(--accent-royal-border)] -translate-y-0.5'
                          : active
                          ? '-translate-y-0.5'
                          : ''
                      }`}
                    >
                      <IconComp className="w-4 h-4" />
                    </span>
                    <span className="truncate max-w-full">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </nav>
        )}
      </div>

      {/* Panduan Visual 2 Langkah Pemasangan iOS Safari (Bottom Sheet Mobile) */}
      <Modal
        isOpen={iosGuideOpen}
        onClose={() => setIosGuideOpen(false)}
        title={`Pasang ${kodeKelas}`}
        subtitle="Panduan iOS Safari"
        icon={<Download className="w-4 h-4" />}
        size="sm"
        mobileSheet
        footer={
          <button
            type="button"
            onClick={() => setIosGuideOpen(false)}
            className="btn-primary tactile-btn min-h-[42px] px-4 py-2 text-xs"
          >
            Mengerti
          </button>
        }
      >
        <ol className="space-y-3 text-xs sm:text-sm text-[var(--text-secondary)]">
          <li className="surface-sub rounded-xl p-3 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg badge-royal flex items-center justify-center shrink-0">
              <Share className="w-4 h-4" />
            </span>
            <span>
              1. Ketuk ikon <strong className="text-[var(--text-primary)]">Bagikan</strong> di bilah
              bawah Safari.
            </span>
          </li>
          <li className="surface-sub rounded-xl p-3 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg badge-info flex items-center justify-center shrink-0">
              <PlusSquare className="w-4 h-4" />
            </span>
            <span>
              2. Pilih{' '}
              <strong className="text-[var(--text-primary)]">Tambahkan ke Layar Utama</strong>, lalu
              ketuk <strong className="text-[var(--text-primary)]">Tambah</strong>.
            </span>
          </li>
        </ol>
      </Modal>

      <CommandPalette
        isOpen={commandOpen}
        onClose={() => setCommandOpen(false)}
        isSuperAdmin={isSuperAdmin}
        hasAdminAccess={hasAdminAccess}
        adminLabel={adminAccess.label}
        isGuest={isGuest}
        forumEnabled={forumEnabled}
        theme={theme}
        matkulList={matkulList}
        activeTugasList={activeTugasList}
        onToggleTheme={onToggleTheme}
        onSelectTab={goRoute}
        onOpenJadwalQuick={handleOpenJadwalQuick}
        onOpenThread={handleOpenThreadFromHome}
        onCreateForumPost={handleCreateForumPost}
        onLogout={handleLogout}
        prefetchTab={prefetchTab}
      />

      <AlertToast
        toasts={toasts}
        onDismiss={dismissAlert}
        onDismissAll={dismissAllAlerts}
      />

      <Modal modal={infoModal} onClose={closeModal} />

      <ConfirmModal
        isOpen={confirmModal.isOpen}
        message={confirmModal.message}
        onConfirm={confirmModal.onConfirm}
        onClose={closeConfirm}
        isAdmin={isSuperAdmin}
        userRoles={derivedManagerRoles}
        options={confirmModal.options}
      />
    </div>
  );
}

export default function App() {
  const [initialRouteInfo] = useState(() => {
    if (typeof window === 'undefined') {
      return {
        route: 'beranda',
        threadId: null,
        canonicalUrl: '/',
        isAuthCallback: false,
        isInvalid: false,
        isDangerous: false,
        needsCanonicalReplace: false,
      };
    }

    return parseSafeRouteFromLocation(
      window.location.pathname,
      window.location.search,
      window.location.hash
    );
  });

  const [theme, setTheme] = useState(() => resolveInitialTheme());
  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(!isSupabaseConfigured);
  const [activeTab, setActiveTabState] = useState(initialRouteInfo.route);
  const [fiturFlags, setFiturFlags] = useState(() => readCachedFiturFlags());
  const [profilMhs, setProfilMhs] = useState(() =>
    sanitizeCachedProfile(readSecureStorageJson(PROFILE_CACHE_KEY, null))
  );
  const [authMeta, setAuthMeta] = useState(() =>
    sanitizeCachedAuthMeta(readSecureStorageJson(AUTH_META_CACHE_KEY, {}))
  );
  const [adminAccess, setAdminAccess] = useState({
    ...EMPTY_ADMIN_ACCESS,
    loading: isSupabaseConfigured,
  });
  const [serverVerifyState, setServerVerifyState] = useState({
    key: '',
    verified: false,
  });
  const [selectedForumThreadId, setSelectedForumThreadId] = useState(
    () => initialRouteInfo.threadId || null
  );
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [showBackOnlineBanner, setShowBackOnlineBanner] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [infoModal, setInfoModal] = useState(null);
  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    message: '',
    onConfirm: null,
    options: {},
  });
  const [toasts, setToasts] = useState([]);
  const [pwaInstallState, setPwaInstallState] = useState(() => ({
    canInstall: false,
    isInstalled: isStandaloneMode(),
    isIosSafari: isIosSafariBrowser(),
    dismissed: isPwaInstallInCooldown(),
  }));
  const [pwaBannerReady, setPwaBannerReady] = useState(false);
  const [pwaInstalling, setPwaInstalling] = useState(false);
  const [pwaBannerExiting, setPwaBannerExiting] = useState(false);
  const [iosGuideOpen, setIosGuideOpen] = useState(false);

  const isMountedRef = useRef(true);
  const lastToastRef = useRef({ signature: '', ts: 0 });
  const lastAuthFingerprintRef = useRef(null);
  const profileFetchSeqRef = useRef(0);
  const adminFetchSeqRef = useRef(0);
  const loggingOutRef = useRef(false);
  const sessionMetaRef = useRef({});
  const activeTabRef = useRef(initialRouteInfo.route);
  const initialInvalidHandledRef = useRef(false);
  const deferredInstallPromptRef = useRef(null);
  const pwaExitTimerRef = useRef(null);
  const overlayPushedRef = useRef(false);
  const overlayStateRef = useRef({
    commandOpen: false,
    hasInfoModal: false,
    hasConfirmModal: false,
    iosGuideOpen: false,
  });

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    sessionMetaRef.current = session?.user?.user_metadata || {};
  }, [session]);

  useEffect(() => {
    overlayStateRef.current = {
      commandOpen,
      hasInfoModal: Boolean(infoModal),
      hasConfirmModal: Boolean(confirmModal.isOpen),
      iosGuideOpen,
    };
  }, [commandOpen, infoModal, confirmModal.isOpen, iosGuideOpen]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (pwaExitTimerRef.current) window.clearTimeout(pwaExitTimerRef.current);
    };
  }, []);

  // Telemetry Error Monitoring V2.0 Alpha (teredaksi penuh dari PII/token/stack trace)
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handleRuntimeError = (event) => {
      recordClientTelemetryError('window-error', event?.error || event?.message || 'RuntimeError');
    };
    const handleUnhandledRejection = (event) => {
      recordClientTelemetryError('unhandled-rejection', event?.reason || 'PromiseRejection');
    };

    window.addEventListener('error', handleRuntimeError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    return () => {
      window.removeEventListener('error', handleRuntimeError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);

  // Sinkronisasi preferensi Adaptive UI V2.0 (accent, fontScale, motion, density) lintas-tab
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    applyUiPreferencesToDocument(readUiPreferences());

    const unsubUiPrefs = onPortalEvent(PORTAL_EVENTS.UI_PREFS_UPDATED, (detail) => {
      applyUiPreferencesToDocument(detail || readUiPreferences());
    });

    const handleUiPrefsStorage = (e) => {
      if (e.key === UI_PREFS_STORAGE_KEY) {
        applyUiPreferencesToDocument(readUiPreferences());
      }
    };

    window.addEventListener('storage', handleUiPrefsStorage);
    return () => {
      unsubUiPrefs();
      window.removeEventListener('storage', handleUiPrefsStorage);
    };
  }, []);

  // Jeda animasi CSS looping saat tab/PWA sedang tersembunyi (document.hidden)
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const syncVisibilityClass = () => {
      document.documentElement.classList.toggle('portal-tab-hidden', Boolean(document.hidden));
    };
    syncVisibilityClass();
    document.addEventListener('visibilitychange', syncVisibilityClass, { passive: true });
    return () => {
      document.removeEventListener('visibilitychange', syncVisibilityClass);
      document.documentElement.classList.remove('portal-tab-hidden');
    };
  }, []);

  // Delayed Trigger Pop-Up Install PWA: 12 detik aktif ATAU scroll >= 35% (lepas listener begitu terpicu)
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (pwaBannerReady || pwaInstallState.isInstalled || pwaInstallState.dismissed) {
      return undefined;
    }

    let triggered = false;
    const triggerNow = () => {
      if (triggered) return;
      triggered = true;
      window.removeEventListener('scroll', onScroll);
      window.clearTimeout(timerId);
      if (isMountedRef.current) setPwaBannerReady(true);
    };

    const onScroll = () => {
      const scrollable = Math.max(
        1,
        (document.documentElement?.scrollHeight || 0) - window.innerHeight
      );
      if (scrollable > 120 && (window.scrollY || 0) / scrollable >= PWA_PROMPT_SCROLL_RATIO) {
        triggerNow();
      }
    };

    const timerId = window.setTimeout(triggerNow, PWA_PROMPT_DELAY_MS);
    window.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      window.clearTimeout(timerId);
      window.removeEventListener('scroll', onScroll);
    };
  }, [pwaBannerReady, pwaInstallState.isInstalled, pwaInstallState.dismissed]);

  // Sinkronisasi feature flags di lapisan App (terpusat via normalizeFeatureFlags)
  useEffect(() => {
    const syncFlagsFromCache = () => {
      setFiturFlags(readCachedFiturFlags());
    };

    const unsubFitur = onPortalEvent(PORTAL_EVENTS.FITUR_UPDATED, (detail) => {
      if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
        setFiturFlags((prev) => normalizeFeatureFlags({ ...prev, ...detail }));
      } else {
        syncFlagsFromCache();
      }
    });

    const handleStorage = (e) => {
      if (e.key === GLOBAL_CACHE_KEY) {
        syncFlagsFromCache();
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      unsubFitur();
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const isFiturAktifApp = useCallback(
    (kode) => evaluateFeatureFlag(fiturFlags, kode),
    [fiturFlags]
  );

  // Sinkronisasi tema DOM, lintas-tab & preferensi sistem
  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handleThemeStorage = (e) => {
      if (e.key === THEME_STORAGE_KEY && (e.newValue === 'dark' || e.newValue === 'light')) {
        setTheme(e.newValue);
      }
    };

    const mediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
    const handleSystemTheme = (e) => {
      try {
        const manual = window.localStorage.getItem(THEME_STORAGE_KEY);
        if (manual === 'dark' || manual === 'light') return;
      } catch {
        // Lanjut ikuti preferensi sistem
      }
      setTheme(e.matches ? 'dark' : 'light');
    };

    window.addEventListener('storage', handleThemeStorage);
    mediaQuery?.addEventListener?.('change', handleSystemTheme);
    return () => {
      window.removeEventListener('storage', handleThemeStorage);
      mediaQuery?.removeEventListener?.('change', handleSystemTheme);
    };
  }, []);

  const handleToggleTheme = useCallback((event) => {
    const commitToggle = () => {
      setTheme((prev) => {
        const next = prev === 'dark' ? 'light' : 'dark';
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          // Abaikan bila storage dibatasi
        }
        return next;
      });
    };

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (
      !prefersReducedMotion &&
      typeof document !== 'undefined' &&
      typeof document.startViewTransition === 'function'
    ) {
      const root = document.documentElement;
      const hasCoords =
        event &&
        typeof event.clientX === 'number' &&
        typeof event.clientY === 'number' &&
        (event.clientX > 0 || event.clientY > 0);

      if (hasCoords) {
        const x = event.clientX;
        const y = event.clientY;
        const maxRadius = Math.hypot(
          Math.max(x, window.innerWidth - x),
          Math.max(y, window.innerHeight - y)
        );
        root.style.setProperty('--vt-x', `${x}px`);
        root.style.setProperty('--vt-y', `${y}px`);
        root.style.setProperty('--vt-r', `${Math.ceil(maxRadius)}px`);
        root.classList.add('vt-circular-reveal');
      }

      const transition = document.startViewTransition(() => {
        commitToggle();
      });
      transition?.finished?.finally(() => {
        root.classList.remove('vt-circular-reveal');
      });
      return;
    }

    commitToggle();
  }, []);

  const userEmail = session?.user?.email || null;
  const userId = session?.user?.id || null;
  const isGuest = !userEmail;
  const isSuperAdmin =
    Boolean(userEmail && normalizeEmail(userEmail) === ADMIN_EMAIL) ||
    Boolean(adminAccess.isSuperAdmin);
  const hasAdminAccess = isSuperAdmin || Boolean(adminAccess.hasAdminAccess);

  const showAlert = useCallback((message, type = 'info', options = {}) => {
    const cleanMsg = sanitizePlainText(message, { maxLen: 220 });
    if (!cleanMsg) return;

    const signature = `${type}:${cleanMsg}`;
    const now = Date.now();
    if (
      lastToastRef.current.signature === signature &&
      now - lastToastRef.current.ts < 1200
    ) {
      return;
    }
    lastToastRef.current = { signature, ts: now };

    const isErrorType = ['error', 'danger'].includes(String(type).toLowerCase());
    const defaultDur = isErrorType ? 3200 : 2500;
    const id = `${now}-${Math.random().toString(36).slice(2, 7)}`;

    const safeAction =
      options.action &&
      typeof options.action === 'object' &&
      typeof options.action.onClick === 'function'
        ? {
            label: sanitizePlainText(options.action.label || 'Urungkan', { maxLen: 24 }),
            onClick: options.action.onClick,
          }
        : undefined;

    setToasts((prev) => [
      ...prev.slice(-2),
      {
        id,
        message: cleanMsg,
        type,
        title: options.title ? sanitizePlainText(options.title, { maxLen: 80 }) : undefined,
        duration: options.duration ?? (safeAction ? 4000 : defaultDur),
        action: safeAction,
      },
    ]);
  }, []);

  const dismissAlert = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const dismissAllAlerts = useCallback(() => {
    setToasts([]);
  }, []);

  const showModal = useCallback((payload) => {
    if (!payload) {
      setInfoModal(null);
      return;
    }
    setInfoModal(typeof payload === 'string' ? { message: payload, type: 'info' } : payload);
  }, []);

  const closeModal = useCallback(() => {
    setInfoModal(null);
  }, []);

  // Pintasan Esc untuk menutup toast teratas saat tidak ada modal aktif
  useEffect(() => {
    if (toasts.length === 0 || confirmModal.isOpen || Boolean(infoModal)) return undefined;
    const handleEscToast = (e) => {
      if (e.key === 'Escape') {
        setToasts((prev) => prev.slice(0, -1));
      }
    };
    window.addEventListener('keydown', handleEscToast);
    return () => window.removeEventListener('keydown', handleEscToast);
  }, [toasts.length, confirmModal.isOpen, infoModal]);

  const showConfirm = useCallback((message, onConfirm, options = {}) => {
    setConfirmModal({
      isOpen: true,
      message,
      onConfirm,
      options,
    });
  }, []);

  const closeConfirm = useCallback(() => {
    setConfirmModal((prev) => ({ ...prev, isOpen: false }));
  }, []);

  // Update PWA Toast terpusat (mendengarkan bridge main.jsx — tanpa registrasi SW ganda)
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const notifySwUpdate = (applyFn) => {
      showAlert('Versi baru tersedia.', 'info', {
        duration: 60000,
        action: {
          label: 'Muat Ulang',
          onClick: () => {
            const handled =
              typeof applyFn === 'function'
                ? applyFn()
                : window.__SIFP013_SW__?.applyUpdate?.();
            if (!handled) {
              window.location.reload();
            }
          },
        },
      });
    };

    const handleSwUpdateEvent = (e) => {
      notifySwUpdate(e?.detail?.applyUpdate);
    };

    if (window.__SIFP013_SW__?.hasUpdate?.()) {
      notifySwUpdate(window.__SIFP013_SW__.applyUpdate);
    }

    window.addEventListener('sifp013-sw-update', handleSwUpdateEvent);
    return () => {
      window.removeEventListener('sifp013-sw-update', handleSwUpdateEvent);
    };
  }, [showAlert]);

  const dismissPwaBanner = useCallback(() => {
    recordPwaInstallDismiss();
    setPwaBannerExiting(true);
    if (pwaExitTimerRef.current) window.clearTimeout(pwaExitTimerRef.current);
    pwaExitTimerRef.current = window.setTimeout(() => {
      if (!isMountedRef.current) return;
      setPwaInstallState((prev) => ({ ...prev, dismissed: true }));
      setPwaBannerExiting(false);
    }, 150);
  }, []);

  // Custom Install Prompt (beforeinstallprompt + appinstalled + bridge untuk Profil.jsx)
  const triggerPwaInstall = useCallback(async () => {
    const promptEvt = deferredInstallPromptRef.current;
    if (!promptEvt) return false;
    setPwaInstalling(true);
    try {
      await promptEvt.prompt();
      const choice = await promptEvt.userChoice;
      deferredInstallPromptRef.current = null;
      if (choice?.outcome === 'accepted') {
        setPwaInstallState((prev) => ({
          ...prev,
          canInstall: false,
          isInstalled: true,
          dismissed: true,
        }));
        return true;
      }
      // Batal dialog browser diperlakukan sebagai penutupan cooldown tanpa error toast
      recordPwaInstallDismiss();
      setPwaInstallState((prev) => ({ ...prev, canInstall: false, dismissed: true }));
      return false;
    } catch {
      return false;
    } finally {
      if (isMountedRef.current) setPwaInstalling(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handleBeforeInstallPrompt = (e) => {
      e.preventDefault();
      deferredInstallPromptRef.current = e;
      setPwaInstallState((prev) => ({
        ...prev,
        canInstall: true,
        isInstalled: isStandaloneMode(),
      }));
    };

    const handleAppInstalled = () => {
      deferredInstallPromptRef.current = null;
      setIosGuideOpen(false);
      setPwaInstallState((prev) => ({
        ...prev,
        canInstall: false,
        isInstalled: true,
        dismissed: true,
      }));
      showAlert('Aplikasi terpasang', 'sukses');
    };

    const standaloneQuery = window.matchMedia?.('(display-mode: standalone)');
    const handleStandaloneChange = (e) => {
      if (e.matches) {
        setPwaInstallState((prev) => ({ ...prev, canInstall: false, isInstalled: true }));
      }
    };

    const handleExternalInstallTrigger = () => {
      void triggerPwaInstall();
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener('sifp013-pwa-install', handleExternalInstallTrigger);
    standaloneQuery?.addEventListener?.('change', handleStandaloneChange);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener('sifp013-pwa-install', handleExternalInstallTrigger);
      standaloneQuery?.removeEventListener?.('change', handleStandaloneChange);
    };
  }, [triggerPwaInstall, showAlert]);

  // Ekspos status PWA ke halaman pendamping (mis. Profil.jsx)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const bridge = {
      canInstall: pwaInstallState.canInstall,
      isInstalled: pwaInstallState.isInstalled,
      isIosSafari: pwaInstallState.isIosSafari,
      promptInstall: triggerPwaInstall,
      openIosGuide: () => setIosGuideOpen(true),
    };
    window.__SIFP013_PWA__ = bridge;
    window.dispatchEvent(new CustomEvent('sifp013-pwa-state', { detail: bridge }));
  }, [pwaInstallState, triggerPwaInstall]);

  // Sinkronisasi 1 entri history ringan saat overlay App terbuka agar tombol Back Android menutup overlay tanpa merusak URL
  const hasAppOverlayOpen =
    commandOpen || Boolean(infoModal) || confirmModal.isOpen || iosGuideOpen;
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const currentUrl =
      `${window.location.pathname}${window.location.search}` ||
      buildSafeRoutePath(activeTabRef.current);

    if (hasAppOverlayOpen && !overlayPushedRef.current) {
      overlayPushedRef.current = true;
      window.history.pushState(
        { route: activeTabRef.current, overlay: 'app-overlay' },
        '',
        currentUrl
      );
    } else if (!hasAppOverlayOpen && overlayPushedRef.current) {
      overlayPushedRef.current = false;
      if (window.history.state?.overlay === 'app-overlay') {
        window.history.replaceState({ route: activeTabRef.current }, '', currentUrl);
      }
    }
  }, [hasAppOverlayOpen]);

  const derivedManagerRoles = useMemo(() => {
    if (!hasAdminAccess || isSuperAdmin) return [];
    if (Array.isArray(adminAccess.rolesList) && adminAccess.rolesList.length > 0) {
      return adminAccess.rolesList;
    }
    return [
      {
        role: adminAccess.isPengurusKelas ? 'sekretaris' : 'panitia',
        label: adminAccess.label || 'Pengurus Kelas',
      },
    ];
  }, [
    hasAdminAccess,
    isSuperAdmin,
    adminAccess.rolesList,
    adminAccess.isPengurusKelas,
    adminAccess.label,
  ]);

  // Sinkronisasi History API kanonis ('/', '/forum', '/forum?thread=...', '/profil', '/login', '/admin-panel')
  const commitTabToHistory = useCallback((routeId, replace = false, { threadId = null } = {}) => {
    const safeRoute = resolvePortalRouteId(routeId) || 'beranda';
    setActiveTabState(safeRoute);
    saveActiveSessionRoute(safeRoute);

    if (typeof window !== 'undefined') {
      const currentHash = String(window.location.hash || '').trim();
      if (isSupabaseAuthCallbackHash(currentHash)) return;

      const nextUrl = buildSafeRoutePath(safeRoute, {
        threadId: safeRoute === 'forum' ? threadId : null,
      });
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      const currentStateRoute = resolvePortalRouteId(window.history.state?.route);
      const isSameTarget = currentUrl === nextUrl && !currentHash;

      if (replace || isSameTarget || currentStateRoute === safeRoute) {
        window.history.replaceState({ route: safeRoute }, '', nextUrl);
      } else {
        window.history.pushState({ route: safeRoute }, '', nextUrl);
      }
    }
  }, []);

  const navigateToRoute = useCallback(
    (nextTab, { replace = false, silent = false, threadId = null } = {}) => {
      const resolved = resolvePortalRouteId(nextTab);
      if (!resolved) {
        logSafeSecurityEvent('route_not_found', { attempted: String(nextTab || '').slice(0, 32) });
        if (!silent) {
          showAlert(SAFE_ACCESS_DENIED_MESSAGES.ROUTE_UNAVAILABLE, 'warning');
        }
        commitTabToHistory('beranda', true);
        return false;
      }

      const access = evaluateRouteAccess(resolved, {
        authReady,
        isGuest,
        isSuperAdmin,
        hasAdminAccess,
        adminAccessLoading: adminAccess.loading,
        isFiturAktif: isFiturAktifApp,
      });

      if (access.status === 'loading') {
        commitTabToHistory(resolved, replace, { threadId });
        return true;
      }

      if (access.status === 'forbidden') {
        logSafeSecurityEvent('route_forbidden', { route: resolved, httpStatus: 403 });
        commitTabToHistory(resolved, replace);
        return false;
      }

      if (!access.allowed) {
        if (access.shouldSavePending) {
          savePendingPostLoginRoute(resolved);
        }
        if (!silent && access.reason) {
          showAlert(access.reason, access.status === 'denied' ? 'warning' : 'info');
        }
        const fallbackRoute = resolvePortalRouteId(access.redirectTo) || 'beranda';
        commitTabToHistory(fallbackRoute, true);
        return false;
      }

      commitTabToHistory(resolved, replace, { threadId });
      return true;
    },
    [
      authReady,
      isGuest,
      isSuperAdmin,
      hasAdminAccess,
      adminAccess.loading,
      isFiturAktifApp,
      showAlert,
      commitTabToHistory,
    ]
  );

  // Kanonisasi URL awal ke History API bersih ('/', '/forum', '/forum?thread=...') tanpa mencemari history
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (initialRouteInfo.isAuthCallback) return;

    const canonicalUrl = buildSafeRoutePath(initialRouteInfo.route, {
      threadId: initialRouteInfo.threadId,
    });
    window.history.replaceState({ route: initialRouteInfo.route }, '', canonicalUrl);
    saveActiveSessionRoute(initialRouteInfo.route);

    if (initialRouteInfo.isInvalid && !initialInvalidHandledRef.current) {
      initialInvalidHandledRef.current = true;
      logSafeSecurityEvent('invalid_initial_route', {
        dangerous: Boolean(initialRouteInfo.isDangerous),
      });
      showAlert(SAFE_ACCESS_DENIED_MESSAGES.ROUTE_UNAVAILABLE, 'warning');
    }
  }, [initialRouteInfo, showAlert]);

  // Bersihkan token callback Auth Supabase (#access_token, #type=recovery) seketika setelah sesi terbaca
  useEffect(() => {
    if (!authReady || typeof window === 'undefined') return;
    if (isSupabaseAuthCallbackHash(window.location.hash)) {
      scrubAuthCallbackHash(buildSafeRoutePath(activeTabRef.current));
    }
  }, [authReady]);

  // Tangkap Back/Forward (popstate) & bookmark hash lama (hashchange) — tutup overlay teratas dahulu
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const applyLocationRoute = () => {
      const parsed = parseSafeRouteFromLocation(
        window.location.pathname,
        window.location.search,
        window.location.hash
      );
      if (parsed.isAuthCallback) return;

      if (parsed.needsCanonicalReplace) {
        window.history.replaceState({ route: parsed.route }, '', parsed.canonicalUrl);
      }
      setActiveTabState(parsed.route);
      saveActiveSessionRoute(parsed.route);
      if (parsed.route === 'forum' && parsed.threadId) {
        setSelectedForumThreadId(parsed.threadId);
      }
      if (parsed.isInvalid) {
        logSafeSecurityEvent('invalid_route_navigation', {
          dangerous: Boolean(parsed.isDangerous),
        });
        showAlert(SAFE_ACCESS_DENIED_MESSAGES.ROUTE_UNAVAILABLE, 'warning');
      }
    };

    const handlePopState = () => {
      const ov = overlayStateRef.current;
      if (ov.hasConfirmModal || ov.hasInfoModal || ov.iosGuideOpen || ov.commandOpen) {
        overlayPushedRef.current = false;
        if (ov.hasConfirmModal) {
          setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        } else if (ov.hasInfoModal) {
          setInfoModal(null);
        } else if (ov.iosGuideOpen) {
          setIosGuideOpen(false);
        } else if (ov.commandOpen) {
          setCommandOpen(false);
        }
        return;
      }

      applyLocationRoute();
    };

    const handleHashChange = () => {
      const rawHash = String(window.location.hash || '').trim();
      if (!rawHash || rawHash === '#' || rawHash === '#/' || isSupabaseAuthCallbackHash(rawHash)) {
        return;
      }
      applyLocationRoute();
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, [showAlert]);

  const prefetchChunk = useCallback((tabId) => {
    const safeRoute = resolvePortalRouteId(tabId);
    if (!safeRoute) return;

    switch (safeRoute) {
      case 'jadwal':
        import('./pages/Jadwal');
        break;
      case 'tugas':
        import('./pages/Tugas');
        break;
      case 'matkul':
        import('./pages/Matkul');
        break;
      case 'anggota':
        import('./pages/Anggota');
        break;
      case 'randomizer':
        import('./pages/Randomizer');
        break;
      case 'kegiatan':
        import('./pages/Kegiatan');
        break;
      case 'forum':
        import('./pages/Forum');
        break;
      case 'profil':
        import('./pages/Profil');
        break;
      case 'admin-panel':
        import('./pages/AdminPanel');
        break;
      default:
        break;
    }
  }, []);

  // Preload chunk tab utama saat browser idle
  useEffect(() => {
    if (!authReady || isGuest || typeof window === 'undefined') return undefined;

    const runIdlePrefetch = () => {
      if (isFiturAktifApp('modul_forum') || isSuperAdmin) {
        prefetchChunk('forum');
      }
      prefetchChunk('profil');
      if (hasAdminAccess) prefetchChunk('admin-panel');
      if (isSuperAdmin) {
        prefetchChunk('jadwal');
        prefetchChunk('tugas');
      }
    };

    if ('requestIdleCallback' in window) {
      const idleId = window.requestIdleCallback(runIdlePrefetch, { timeout: 2200 });
      return () => window.cancelIdleCallback(idleId);
    }
    const timerId = window.setTimeout(runIdlePrefetch, 1200);
    return () => window.clearTimeout(timerId);
  }, [authReady, isGuest, hasAdminAccess, isSuperAdmin, isFiturAktifApp, prefetchChunk]);

  const fetchProfilMhs = useCallback(async (email, uid, meta = {}) => {
    const seq = ++profileFetchSeqRef.current;
    const cleanEmail = normalizeEmail(email);

    const nextMeta = sanitizeCachedAuthMeta(meta);
    setAuthMeta(nextMeta);

    if (!cleanEmail && !uid) {
      setProfilMhs(null);
      removeStorageKey(PROFILE_CACHE_KEY);
      removeStorageKey(AUTH_META_CACHE_KEY);
      return;
    }

    writeSecureStorageJson(AUTH_META_CACHE_KEY, nextMeta);
    if (!isSupabaseConfigured) return;

    try {
      let query = supabase
        .from('mahasiswa')
        .select('id, no, nim, nama, userId, username, email, nickname, avatar_url');

      if (cleanEmail) {
        query = query.ilike('email', cleanEmail);
      } else {
        query = query.eq('userId', uid);
      }

      const { data, error } = await query.maybeSingle();
      if (!isMountedRef.current || seq !== profileFetchSeqRef.current) return;

      if (!error && data) {
        const merged = sanitizeCachedProfile({
          ...data,
          nickname: data.nickname || nextMeta.nickname || '',
          avatar_url: data.avatar_url || nextMeta.avatar_url || '',
        });
        setProfilMhs(merged);
        writeSecureStorageJson(PROFILE_CACHE_KEY, merged);
      } else if (!error && !data) {
        setProfilMhs(null);
        removeStorageKey(PROFILE_CACHE_KEY);
      }
    } catch {
      // Pertahankan cache profil terakhir saat koneksi bermasalah
    }
  }, []);

  const fetchAdminAccess = useCallback(async (email) => {
    const seq = ++adminFetchSeqRef.current;
    const cleanEmail = normalizeEmail(email);

    if (!cleanEmail) {
      setAdminAccess({ ...EMPTY_ADMIN_ACCESS });
      return;
    }

    if (cleanEmail === ADMIN_EMAIL) {
      setAdminAccess({
        loading: false,
        hasAdminAccess: true,
        isSuperAdmin: true,
        isPengurusKelas: true,
        isPanitiaMakrab: true,
        assignedEvents: ['makrab'],
        permissions: ['*'],
        rolesList: [],
        label: 'Administrator Utama',
      });
      return;
    }

    if (!isSupabaseConfigured) {
      setAdminAccess({ ...EMPTY_ADMIN_ACCESS });
      return;
    }

    setAdminAccess((prev) => ({ ...prev, loading: true }));

    try {
      const userRolesRes = await supabase
        .from('user_roles')
        .select('id, role, kegiatan_id, kegiatan ( id, nama, status )')
        .ilike('user_email', cleanEmail);

      if (!isMountedRef.current || seq !== adminFetchSeqRef.current) return;

      const delegatedRows =
        !userRolesRes.error && Array.isArray(userRolesRes.data) ? userRolesRes.data : [];

      if (delegatedRows.length === 0) {
        setAdminAccess({ ...EMPTY_ADMIN_ACCESS });
        return;
      }

      const normalizedDelegated = delegatedRows.map((row) => {
        const normalizedRole = sanitizePlainText(row.role, { maxLen: 40 }).toLowerCase();
        return {
          id: row.id,
          role: normalizedRole,
          kegiatan_id: row.kegiatan_id ?? null,
          kegiatan_nama: sanitizePlainText(row.kegiatan?.nama || '', { maxLen: 120 }),
          label:
            normalizedRole === 'sekretaris'
              ? 'Sekretaris / PJ Akademik'
              : normalizedRole === 'bendahara'
              ? 'Bendahara Kelas'
              : row.kegiatan?.nama
              ? `Panitia: ${sanitizePlainText(row.kegiatan.nama, { maxLen: 80 })}`
              : 'Panitia Kegiatan',
        };
      });

      const isPengurus = normalizedDelegated.some(
        (r) => r.role === 'sekretaris' || r.role === 'bendahara'
      );
      const isPanitia = normalizedDelegated.some((r) => r.role === 'panitia');
      const assignedEvents = normalizedDelegated
        .filter((r) => r.role === 'panitia')
        .map((r) => (r.kegiatan_id ? String(r.kegiatan_id) : 'all'));

      const resolvedLabel =
        normalizedDelegated[0]?.label || (isPengurus ? 'Pengurus Kelas' : 'Panitia Kegiatan');

      setAdminAccess({
        loading: false,
        hasAdminAccess: true,
        isSuperAdmin: false,
        isPengurusKelas: isPengurus,
        isPanitiaMakrab: isPanitia,
        assignedEvents,
        permissions: [],
        rolesList: normalizedDelegated,
        label: resolvedLabel,
      });
    } catch {
      if (!isMountedRef.current || seq !== adminFetchSeqRef.current) return;
      setAdminAccess({ ...EMPTY_ADMIN_ACCESS });
    }
  }, []);

  // Sinkronisasi sesi Auth (termasuk deteksi login/logout dari tab lain via storage event)
  useEffect(() => {
    if (!isSupabaseConfigured) {
      setAuthReady(true);
      setAdminAccess({ ...EMPTY_ADMIN_ACCESS });
      return undefined;
    }

    let active = true;

    const syncSessionIdentity = (currentSession, forceRefresh = false) => {
      if (!active) return;
      setSession(currentSession || null);
      setAuthReady(true);

      const email = currentSession?.user?.email || null;
      const uid = currentSession?.user?.id || null;
      const meta = currentSession?.user?.user_metadata || {};
      const fingerprint = `${uid || 'guest'}:${normalizeEmail(email)}:${meta?.nickname || ''}:${meta?.avatar_url || ''}`;

      if (!forceRefresh && lastAuthFingerprintRef.current === fingerprint) {
        return;
      }
      lastAuthFingerprintRef.current = fingerprint;

      if (!email && !uid) {
        clearForumCacheStorage();
        clearPortalSensitiveStorage();
        clearSwUserCachesSafe();
        clearAppBadgeSafe();
      }

      fetchProfilMhs(email, uid, meta);
      fetchAdminAccess(email);
    };

    supabase.auth
      .getSession()
      .then(({ data }) => {
        syncSessionIdentity(data?.session || null, false);
      })
      .catch(() => {
        syncSessionIdentity(null, false);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      const force = event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED';
      syncSessionIdentity(nextSession || null, force);
    });

    const handleCrossTabAuthSync = (e) => {
      if (e.key !== AUTH_STORAGE_KEY) return;
      supabase.auth
        .getSession()
        .then(({ data }) => {
          syncSessionIdentity(data?.session || null, true);
        })
        .catch(() => {
          syncSessionIdentity(null, true);
        });
    };

    window.addEventListener('storage', handleCrossTabAuthSync);

    return () => {
      active = false;
      subscription?.unsubscribe();
      window.removeEventListener('storage', handleCrossTabAuthSync);
    };
  }, [fetchProfilMhs, fetchAdminAccess]);

  // Sinkronisasi profil via Event Bus & Storage
  useEffect(() => {
    if (!authReady || (!userEmail && !userId)) return undefined;

    const debouncedRefreshProfile = createDebouncedFn(() => {
      fetchProfilMhs(userEmail, userId, sessionMetaRef.current);
    }, 250);

    const unsubProfile = onPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED, debouncedRefreshProfile);

    const handleStorageSync = (e) => {
      if (e.key === PROFILE_CACHE_KEY) {
        setProfilMhs(sanitizeCachedProfile(readSecureStorageJson(PROFILE_CACHE_KEY, null)));
      } else if (e.key === AUTH_META_CACHE_KEY) {
        setAuthMeta(sanitizeCachedAuthMeta(readSecureStorageJson(AUTH_META_CACHE_KEY, {})));
      }
    };

    window.addEventListener('storage', handleStorageSync);

    return () => {
      debouncedRefreshProfile.cancel();
      unsubProfile();
      window.removeEventListener('storage', handleStorageSync);
    };
  }, [authReady, userEmail, userId, fetchProfilMhs]);

  // Sinkronisasi role delegasi (user_roles) secara real-time
  useEffect(() => {
    if (!authReady || !userEmail) return undefined;
    const cleanEmail = normalizeEmail(userEmail);

    const debouncedRefreshRoles = createDebouncedFn(() => {
      fetchAdminAccess(userEmail);
    }, 250);

    const unsubRoles = onPortalEvent(PORTAL_EVENTS.ROLES_UPDATED, debouncedRefreshRoles);

    let cancelled = false;
    let channel = null;
    const joinTimer = isSupabaseConfigured
      ? window.setTimeout(() => {
          if (cancelled || !isMountedRef.current) return;
          const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          channel = supabase
            .channel(`admin-roles-${cleanEmail}-${uid}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'user_roles' },
              (payload) => {
                const affectedEmail = normalizeEmail(
                  payload.new?.user_email || payload.old?.user_email
                );
                if (affectedEmail === cleanEmail) {
                  debouncedRefreshRoles();
                }
              }
            )
            .subscribe();
        }, 80)
      : null;

    return () => {
      cancelled = true;
      if (joinTimer) window.clearTimeout(joinTimer);
      debouncedRefreshRoles.cancel();
      unsubRoles();
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [authReady, userEmail, fetchAdminAccess]);

  // Slim Offline Banner: pulih otomatis dalam 2 detik
  useEffect(() => {
    let onlineTimer = null;
    const handleOnline = () => {
      setIsOnline(true);
      setShowBackOnlineBanner(true);
      if (onlineTimer) clearTimeout(onlineTimer);
      onlineTimer = setTimeout(() => setShowBackOnlineBanner(false), 2000);
    };
    const handleOffline = () => {
      if (onlineTimer) clearTimeout(onlineTimer);
      setIsOnline(false);
      setShowBackOnlineBanner(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      if (onlineTimer) clearTimeout(onlineTimer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Route Guard reaktif terpusat
  useEffect(() => {
    if (!authReady) return;

    const access = evaluateRouteAccess(activeTab, {
      authReady,
      isGuest,
      isSuperAdmin,
      hasAdminAccess,
      adminAccessLoading: adminAccess.loading,
      isFiturAktif: isFiturAktifApp,
    });

    if (access.status === 'loading') return;
    if (access.status === 'forbidden') {
      logSafeSecurityEvent('route_forbidden_reactive', { route: activeTab, httpStatus: 403 });
      return;
    }

    if (!access.allowed) {
      if (access.shouldSavePending) {
        savePendingPostLoginRoute(activeTab);
      }
      if (access.reason) {
        showAlert(access.reason, access.status === 'denied' ? 'warning' : 'info');
      }
      const target = resolvePortalRouteId(access.redirectTo) || 'beranda';
      commitTabToHistory(target, true);
    }
  }, [
    authReady,
    isGuest,
    isSuperAdmin,
    hasAdminAccess,
    adminAccess.loading,
    activeTab,
    isFiturAktifApp,
    showAlert,
    commitTabToHistory,
  ]);

  // Verifikasi server langsung sebelum merender AdminPanel / rute khusus pengelola
  const requiredVerifyKey = useMemo(() => {
    if (!authReady || isGuest || adminAccess.loading || !hasAdminAccess) return '';
    if (activeTab !== 'admin-panel' && !ADMIN_ONLY_ROUTES.includes(activeTab)) return '';
    return `${userId || ''}:${normalizeEmail(userEmail)}:${activeTab}`;
  }, [authReady, isGuest, adminAccess.loading, hasAdminAccess, activeTab, userId, userEmail]);

  const serverAdminVerified =
    !isSupabaseConfigured ||
    (Boolean(requiredVerifyKey) &&
      serverVerifyState.key === requiredVerifyKey &&
      serverVerifyState.verified);

  useEffect(() => {
    if (!requiredVerifyKey || !isSupabaseConfigured) return undefined;
    if (serverVerifyState.key === requiredVerifyKey && serverVerifyState.verified) {
      return undefined;
    }

    let cancelled = false;

    verifyAuthorizedAdmin(supabase, {
      allowPengurus: true,
      allowPanitia: true,
      allowBendahara: true,
    })
      .then((res) => {
        if (cancelled || !isMountedRef.current) return;
        const requiresSuper = ADMIN_ONLY_ROUTES.includes(activeTab);
        const isAllowed = Boolean(res?.authorized && (!requiresSuper || res?.isSuperAdmin));

        if (isAllowed) {
          setServerVerifyState({ key: requiredVerifyKey, verified: true });
        } else {
          logSafeSecurityEvent('server_admin_verify_denied', { route: activeTab });
          setServerVerifyState({ key: '', verified: false });
          setAdminAccess({ ...EMPTY_ADMIN_ACCESS });
        }
      })
      .catch(() => {
        if (cancelled || !isMountedRef.current) return;
        setServerVerifyState({ key: '', verified: false });
        setAdminAccess({ ...EMPTY_ADMIN_ACCESS });
        showAlert('Gagal memverifikasi hak akses.', 'error');
        commitTabToHistory('beranda', true);
      });

    return () => {
      cancelled = true;
    };
  }, [requiredVerifyKey, activeTab, serverVerifyState, showAlert, commitTabToHistory]);

  const isAuthTab = ['login', 'register', 'register-eksternal'].includes(activeTab);
  const prevAuthTabRef = useRef(isAuthTab);
  const hasMountedTabScrollRef = useRef(false);
  useEffect(() => {
    if (!hasMountedTabScrollRef.current) {
      hasMountedTabScrollRef.current = true;
      prevAuthTabRef.current = isAuthTab;
      return;
    }
    const stayedInAuth = prevAuthTabRef.current && isAuthTab;
    prevAuthTabRef.current = isAuthTab;
    if (!stayedInAuth) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [activeTab, isAuthTab]);

  const handleLogout = useCallback(
    async ({ reason = 'manual' } = {}) => {
      if (loggingOutRef.current) return;
      loggingOutRef.current = true;
      try {
        if (isSupabaseConfigured) {
          await supabase.auth.signOut().catch(() => {});
        }
        lastAuthFingerprintRef.current = 'guest:';
        setSession(null);
        setProfilMhs(null);
        setAuthMeta({});
        setAdminAccess({ ...EMPTY_ADMIN_ACCESS });
        setServerVerifyState({ key: '', verified: false });
        setSelectedForumThreadId(null);
        clearPendingPostLoginRoute();
        clearPendingForumThreadId();
        clearActiveSessionRoute();
        clearForumCacheStorage();
        clearPortalSensitiveStorage();
        clearSwUserCachesSafe();
        clearAppBadgeSafe();
        commitTabToHistory('beranda', true);
        showAlert(
          reason === 'idle' ? 'Sesi berakhir otomatis.' : 'Berhasil keluar.',
          'info'
        );
      } finally {
        loggingOutRef.current = false;
      }
    },
    [commitTabToHistory, showAlert]
  );

  const handleProfileUpdated = useCallback(() => {
    fetchProfilMhs(userEmail, userId, sessionMetaRef.current);
  }, [fetchProfilMhs, userEmail, userId]);

  const uiHandlers = useMemo(
    () => ({
      setActiveTab: navigateToRoute,
      navigateToRoute,
      showConfirm,
      showAlert,
      showModal,
      prefetchChunk,
    }),
    [navigateToRoute, showConfirm, showAlert, showModal, prefetchChunk]
  );

  return (
    <PortalProvider
      authReady={authReady}
      userEmail={userEmail}
      userId={userId}
      isAdmin={isSuperAdmin}
      hasAdminAccess={hasAdminAccess}
      adminAccessLoading={adminAccess.loading}
      isAuthenticated={!isGuest}
      uiHandlers={uiHandlers}
    >
      <AppShell
        authReady={authReady}
        activeTab={activeTab}
        setActiveTab={navigateToRoute}
        navigateToRoute={navigateToRoute}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        profilMhs={profilMhs}
        authMeta={authMeta}
        adminAccess={adminAccess}
        serverAdminVerified={serverAdminVerified}
        isSuperAdmin={isSuperAdmin}
        hasAdminAccess={hasAdminAccess}
        isGuest={isGuest}
        userEmail={userEmail}
        userId={userId}
        derivedManagerRoles={derivedManagerRoles}
        selectedForumThreadId={selectedForumThreadId}
        setSelectedForumThreadId={setSelectedForumThreadId}
        isOnline={isOnline}
        showBackOnlineBanner={showBackOnlineBanner}
        infoModal={infoModal}
        closeModal={closeModal}
        showModal={showModal}
        confirmModal={confirmModal}
        closeConfirm={closeConfirm}
        showConfirm={showConfirm}
        showAlert={showAlert}
        toasts={toasts}
        dismissAlert={dismissAlert}
        dismissAllAlerts={dismissAllAlerts}
        handleLogout={handleLogout}
        onProfileUpdated={handleProfileUpdated}
        commandOpen={commandOpen}
        setCommandOpen={setCommandOpen}
        pwaInstallState={pwaInstallState}
        pwaBannerReady={pwaBannerReady}
        pwaInstalling={pwaInstalling}
        pwaBannerExiting={pwaBannerExiting}
        iosGuideOpen={iosGuideOpen}
        setIosGuideOpen={setIosGuideOpen}
        onTriggerPwaInstall={triggerPwaInstall}
        onDismissPwaBanner={dismissPwaBanner}
      />
    </PortalProvider>
  );
}