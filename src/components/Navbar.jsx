import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import {
  Calendar,
  Home,
  MessageSquare,
  Shield,
  BookOpen,
  LogOut,
  LogIn,
  UserPlus,
  UserCircle2,
  Menu,
  X,
  ChevronDown,
  Search,
  CheckSquare,
  Users,
  Dices,
  Tent,
  ShieldCheck,
  Sun,
  Moon,
  ArrowUp,
} from 'lucide-react';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_ROUTE_TITLES,
  createThrottledFn,
  readSecureStorageJson,
  resolvePortalRouteId,
  sanitizeAvatarUrl,
  sanitizePlainText,
} from '../utils/portalUtils';
import NotificationBell from './NotificationBell';
import SafeAvatar from './SafeAvatar';

const PENDING_QUICK_MODAL_KEY = 'sifp013_pending_quick_modal';
const FORUM_CACHE_KEY_V3 = 'sifp013_forum_cache_v3';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ADMIN_MANAGE_ITEMS = [
  { id: 'matkul', label: 'Mata Kuliah', icon: BookOpen },
  { id: 'anggota', label: 'Mahasiswa', icon: Users },
  { id: 'randomizer', label: 'Acak Kelompok', icon: Dices },
  { id: 'kegiatan', label: 'Kegiatan', icon: Tent },
];

function readCachedForumThreadsSafe() {
  const raw = readSecureStorageJson(FORUM_CACHE_KEY_V3, null);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.threads)) return [];
  return raw.threads
    .filter((t) => t && typeof t === 'object' && !t.is_mention_only && t.id && t.judul)
    .slice(0, 30)
    .map((t) => ({
      id: String(t.id),
      judul: sanitizePlainText(t.judul, { maxLen: 100 }),
      kategori: sanitizePlainText(t.kategori || 'Diskusi', { maxLen: 32 }),
      matkul: sanitizePlainText(t.matkul || '', { maxLen: 64 }),
    }))
    .filter((t) => Boolean(t.judul));
}

export default function Navbar({
  activeTab = 'beranda',
  setActiveTab,
  navigateToRoute,
  theme = 'light',
  onToggleTheme,
  userEmail = null,
  userId = null,
  isAdmin = false,
  profilMhs = null,
  authMeta = {},
  hasAdminAccess = false,
  onOpenLogin,
  onLogout,
  onOpenThread,
  onOpenCommandPalette,
}) {
  const {
    aktifSmt = 3,
    matkulList = [],
    prefetchTab,
    isFiturAktif,
    activeTugasList = [],
    urgentTugasCount = 0,
    navigateToRoute: ctxNavigateToRoute,
  } = usePortalData() || {};

  const [mobileOpen, setMobileOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [manageMenuOpen, setManageMenuOpen] = useState(false);
  const [isCapsule, setIsCapsule] = useState(false);
  const [headroomHidden, setHeadroomHidden] = useState(false);

  // Inline Expanding Search Desktop
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const userMenuRef = useRef(null);
  const manageMenuRef = useRef(null);
  const searchBoxRef = useRef(null);
  const searchInputRef = useRef(null);
  const lastScrollYRef = useRef(0);

  const isGuest = !userEmail;
  const isDark = theme === 'dark';
  const currentTab = resolvePortalRouteId(activeTab) || 'beranda';
  const validUserId =
    userId && UUID_PATTERN.test(String(userId).trim()) ? String(userId).trim() : null;
  const forumEnabled =
    typeof isFiturAktif === 'function' ? isFiturAktif('modul_forum') : true;
  const canAccessForum = !isGuest && (forumEnabled || isAdmin);

  const isManageActive = ADMIN_MANAGE_ITEMS.some((item) => item.id === currentTab);
  const isInteractiveOpen =
    searchFocused || userMenuOpen || manageMenuOpen || mobileOpen;

  // Smart Floating Capsule Shrink & Headroom (Auto-Hide & Peek)
  useEffect(() => {
    const handleScroll = createThrottledFn(() => {
      const y = window.scrollY || 0;
      const prevY = lastScrollYRef.current;
      lastScrollYRef.current = y;

      setIsCapsule(y > 96);

      const notifOpen = Boolean(document.querySelector('[data-notif-open="true"]'));
      if (isInteractiveOpen || notifOpen || y < 220) {
        setHeadroomHidden(false);
        return;
      }

      const delta = y - prevY;
      if (delta > 12 && (currentTab === 'forum' || y > 360)) {
        setHeadroomHidden(true);
      } else if (delta < -8) {
        setHeadroomHidden(false);
      }
    }, 60);

    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      handleScroll.cancel();
      window.removeEventListener('scroll', handleScroll);
    };
  }, [currentTab, isInteractiveOpen]);

  const goTab = useCallback(
    (tabId) => {
      setMobileOpen(false);
      setUserMenuOpen(false);
      setManageMenuOpen(false);
      setSearchFocused(false);
      setSearchQuery('');
      const safeRoute = resolvePortalRouteId(tabId);
      if (!safeRoute) return;
      const navigatorFn = navigateToRoute || setActiveTab || ctxNavigateToRoute;
      navigatorFn?.(safeRoute);
    },
    [navigateToRoute, setActiveTab, ctxNavigateToRoute]
  );

  const handleLogoClick = useCallback(() => {
    if (typeof window !== 'undefined' && window.scrollY > 240) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    goTab('beranda');
  }, [goTab]);

  const handlePrefetch = useCallback(
    (tabId) => {
      const safeRoute = resolvePortalRouteId(tabId);
      if (!safeRoute) return;
      if (safeRoute === 'forum' && isGuest) return;
      prefetchTab?.(safeRoute);
    },
    [prefetchTab, isGuest]
  );

  const handleOpenTaskDestination = useCallback(
    (targetId = null) => {
      if (isAdmin) {
        goTab('tugas');
        return;
      }

      const detail = {
        type: 'tugas',
        targetId: targetId ? sanitizePlainText(String(targetId), { maxLen: 80 }) : null,
        ts: Date.now(),
      };

      try {
        sessionStorage.setItem(PENDING_QUICK_MODAL_KEY, JSON.stringify(detail));
      } catch {
        // Abaikan jika sessionStorage dibatasi
      }

      goTab('beranda');

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('sifp013-open-quick-modal', { detail }));
      }
    },
    [isAdmin, goTab]
  );

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target)) {
        setUserMenuOpen(false);
      }
      if (manageMenuRef.current && !manageMenuRef.current.contains(e.target)) {
        setManageMenuOpen(false);
      }
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target)) {
        setSearchFocused(false);
      }
    };

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setUserMenuOpen(false);
        setManageMenuOpen(false);
        setMobileOpen(false);
        setSearchFocused(false);
        searchInputRef.current?.blur();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Hasil Instan Inline Expanding Search (Mode Tamu: 0 hasil forum & 0 kueri forum_threads)
  const instantSearchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!searchFocused || !q) return [];

    const results = [];

    const navCandidates = [
      { id: 'beranda', title: 'Beranda', sub: 'Jadwal & pengumuman', icon: Home },
      ...(canAccessForum
        ? [{ id: 'forum', title: 'Forum', sub: 'Diskusi kelas', icon: MessageSquare }]
        : []),
      ...(hasAdminAccess
        ? [{ id: 'admin-panel', title: 'Panel', sub: 'Pengaturan kelas', icon: ShieldCheck }]
        : []),
      ...(!isGuest
        ? [{ id: 'profil', title: 'Profil', sub: 'Akun & keamanan', icon: UserCircle2 }]
        : []),
    ];

    navCandidates.forEach((item) => {
      if (item.title.toLowerCase().includes(q) || item.sub.toLowerCase().includes(q)) {
        results.push({
          key: `nav-${item.id}`,
          group: 'Halaman',
          title: item.title,
          sub: item.sub,
          icon: item.icon,
          onSelect: () => goTab(item.id),
        });
      }
    });

    (Array.isArray(matkulList) ? matkulList : [])
      .filter((m) => {
        const nama = String(m?.nama || '').toLowerCase();
        const dosen = String(m?.dosen || '').toLowerCase();
        return nama.includes(q) || dosen.includes(q);
      })
      .slice(0, 3)
      .forEach((m) => {
        results.push({
          key: `mk-${m.id}`,
          group: 'Matkul',
          title: sanitizePlainText(m.nama || 'Mata Kuliah', { maxLen: 80 }),
          sub: sanitizePlainText(m.dosen || `SMT ${m.semester || aktifSmt}`, { maxLen: 60 }),
          icon: BookOpen,
          onSelect: () => (isAdmin ? goTab('matkul') : goTab('beranda')),
        });
      });

    if (canAccessForum) {
      readCachedForumThreadsSafe()
        .filter(
          (t) =>
            t.judul.toLowerCase().includes(q) ||
            t.kategori.toLowerCase().includes(q) ||
            t.matkul.toLowerCase().includes(q)
        )
        .slice(0, 3)
        .forEach((t) => {
          results.push({
            key: `thr-${t.id}`,
            group: 'Forum',
            title: t.judul,
            sub: t.matkul ? `${t.kategori} • ${t.matkul}` : t.kategori,
            icon: MessageSquare,
            onSelect: () => {
              setSearchFocused(false);
              setSearchQuery('');
              onOpenThread?.(t.id);
            },
          });
        });
    }

    return results.slice(0, 7);
  }, [
    searchFocused,
    searchQuery,
    canAccessForum,
    hasAdminAccess,
    isGuest,
    matkulList,
    aktifSmt,
    isAdmin,
    goTab,
    onOpenThread,
  ]);

  const profilNickname = profilMhs?.nickname;
  const profilUsername = profilMhs?.username;
  const profilNama = profilMhs?.nama;
  const profilAvatar = profilMhs?.avatar_url;
  const authNickname = authMeta?.nickname;
  const authAvatar = authMeta?.avatar_url;

  const displayName = useMemo(
    () =>
      sanitizePlainText(
        profilNickname ||
          profilUsername ||
          profilNama ||
          authNickname ||
          userEmail?.split('@')[0] ||
          'Mahasiswa',
        { maxLen: 28 }
      ) || 'Mahasiswa',
    [profilNickname, profilUsername, profilNama, authNickname, userEmail]
  );

  const avatarUrl = useMemo(
    () => sanitizeAvatarUrl(profilAvatar || authAvatar || ''),
    [profilAvatar, authAvatar]
  );

  const initials = useMemo(
    () =>
      displayName
        .split(' ')
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase())
        .join('') || 'SI',
    [displayName]
  );

  const kodeKelas = `${String(aktifSmt).padStart(2, '0')}SIFP013`;
  const activeContextLabel = PORTAL_ROUTE_TITLES[currentTab] || 'SI UNPAM';

  const desktopTabClass = (isActive) =>
    `inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold border transition-colors duration-150 active:scale-95 cursor-pointer group/nav ${
      isActive
        ? 'bg-[var(--accent-royal-soft)] text-[var(--accent-royal)] border-[var(--accent-royal-border)]'
        : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-sub)]'
    }`;

  const mobileTabClass = (isActive) =>
    `inline-flex items-center gap-2 px-3 py-2.5 rounded-xl text-xs font-bold transition-colors duration-150 active:scale-95 cursor-pointer ${
      isActive
        ? 'bg-[var(--accent-royal-soft)] text-[var(--accent-royal)] border border-[var(--accent-royal-border)]'
        : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)]'
    }`;

  return (
    <header
      className={`sticky top-0 z-30 navbar-headroom ${
        headroomHidden ? 'navbar-headroom-hidden' : ''
      } ${isCapsule ? 'pt-2 px-2.5 sm:px-5' : ''}`}
    >
      <div
        className={`relative text-[var(--text-primary)] transition-[border-radius,max-width,background-color,border-color] duration-200 ${
          isCapsule
            ? 'max-w-6xl mx-auto portal-navbar-capsule'
            : 'w-full liquid-glass-nav border-b'
        }`}
      >
        <div
          className={`max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3 transition-[height] duration-200 ${
            isCapsule ? 'h-14' : 'h-16'
          }`}
        >
          {/* Brand — Dynamic Context Swap + Smart Scroll-to-Top Logo SI */}
          <button
            type="button"
            onClick={handleLogoClick}
            title={isCapsule ? 'Ke atas' : 'Beranda'}
            aria-label={isCapsule ? 'Kembali ke atas halaman' : 'Ke Beranda'}
            className="flex items-center gap-2.5 group shrink-0 text-left cursor-pointer rounded-xl active:scale-95 transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]"
          >
            <div className="logo-si-sweep w-9 h-9 rounded-xl bg-gradient-to-br from-[#38BDF8] to-[#2563EB] p-[1px] shadow-sm">
              <div className="w-full h-full rounded-[11px] bg-[#0F172A] flex items-center justify-center font-black text-xs tracking-tight text-[#38BDF8] group-hover:text-white transition-colors duration-150">
                {isCapsule ? (
                  <ArrowUp className="w-4 h-4 text-[#38BDF8] group-hover:-translate-y-0.5 transition-transform" />
                ) : (
                  'SI'
                )}
              </div>
            </div>
            <div className="leading-tight overflow-hidden">
              <span className="block text-sm font-extrabold tracking-wide text-[var(--text-primary)]">
                {kodeKelas}
              </span>
              <span
                key={isCapsule ? `ctx-${currentTab}` : 'ctx-default'}
                className="block text-[10px] font-semibold text-[var(--accent-cyan)] nav-context-swap truncate max-w-[116px]"
              >
                {isCapsule ? activeContextLabel : 'SI UNPAM'}
              </span>
            </div>
          </button>

          {/* Desktop Nav (Zero-Reflow Direct Active Styling) */}
          <nav className="hidden md:flex items-center gap-1" aria-label="Navigasi Utama">
            <button
              type="button"
              aria-current={currentTab === 'beranda' ? 'page' : undefined}
              onClick={() => goTab('beranda')}
              className={desktopTabClass(currentTab === 'beranda')}
            >
              <Home className="w-3.5 h-3.5 group-hover/nav:scale-110 transition-transform duration-150" />
              <span>Beranda</span>
            </button>

            {canAccessForum && (
              <button
                type="button"
                aria-current={currentTab === 'forum' ? 'page' : undefined}
                onMouseEnter={() => handlePrefetch('forum')}
                onClick={() => goTab('forum')}
                className={desktopTabClass(currentTab === 'forum')}
              >
                <MessageSquare className="w-3.5 h-3.5 group-hover/nav:scale-110 transition-transform duration-150" />
                <span>Forum</span>
              </button>
            )}

            {isAdmin && (
              <>
                <button
                  type="button"
                  aria-current={currentTab === 'jadwal' ? 'page' : undefined}
                  onMouseEnter={() => handlePrefetch('jadwal')}
                  onClick={() => goTab('jadwal')}
                  className={desktopTabClass(currentTab === 'jadwal')}
                >
                  <Calendar className="w-3.5 h-3.5 group-hover/nav:scale-110 transition-transform duration-150" />
                  <span>Jadwal</span>
                </button>

                <button
                  type="button"
                  aria-current={currentTab === 'tugas' ? 'page' : undefined}
                  onMouseEnter={() => handlePrefetch('tugas')}
                  onClick={() => goTab('tugas')}
                  className={desktopTabClass(currentTab === 'tugas')}
                >
                  <CheckSquare className="w-3.5 h-3.5 group-hover/nav:scale-110 transition-transform duration-150" />
                  <span>Tugas</span>
                </button>

                <div className="relative" ref={manageMenuRef}>
                  <button
                    type="button"
                    aria-expanded={manageMenuOpen}
                    aria-haspopup="menu"
                    onClick={() => {
                      setManageMenuOpen((prev) => !prev);
                      setUserMenuOpen(false);
                    }}
                    className={desktopTabClass(isManageActive)}
                  >
                    <span>Kelola</span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-[var(--text-muted)] transition-transform duration-150 ${
                        manageMenuOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {manageMenuOpen && (
                    <div
                      role="menu"
                      className="surface-overlay absolute left-0 mt-2 w-48 rounded-2xl p-1.5 z-[40] animate-scale-fade"
                    >
                      {ADMIN_MANAGE_ITEMS.map((item) => {
                        const IconComp = item.icon;
                        const isItemActive = currentTab === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="menuitem"
                            onMouseEnter={() => handlePrefetch(item.id)}
                            onClick={() => goTab(item.id)}
                            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-left transition-colors duration-150 cursor-pointer ${
                              isItemActive
                                ? 'bg-[var(--accent-royal-soft)] text-[var(--accent-royal)]'
                                : 'text-[var(--text-primary)] hover:bg-[var(--surface-sub)]'
                            }`}
                          >
                            <IconComp className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                            <span>{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}

            {hasAdminAccess && (
              <button
                type="button"
                aria-current={currentTab === 'admin-panel' ? 'page' : undefined}
                onMouseEnter={() => handlePrefetch('admin-panel')}
                onClick={() => goTab('admin-panel')}
                className={desktopTabClass(currentTab === 'admin-panel')}
              >
                <ShieldCheck className="w-3.5 h-3.5 group-hover/nav:scale-110 transition-transform duration-150" />
                <span>Panel</span>
              </button>
            )}
          </nav>

          {/* Right Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Tombol Cari Mobile hanya untuk Admin/Pengurus (Non-Admin sudah punya tab Cari di Mobile Dock) */}
            {onOpenCommandPalette && hasAdminAccess && (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                aria-label="Cari di portal"
                className="sm:hidden w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
              >
                <Search className="w-4 h-4 text-[var(--accent-cyan)]" />
              </button>
            )}

            {/* Desktop Inline Expanding Search Elastis + Hasil Instan */}
            <div ref={searchBoxRef} className="relative hidden sm:block">
              <div
                className={`flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[var(--surface-sub)] border transition-[width,border-color,background-color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  searchFocused
                    ? 'w-60 lg:w-72 bg-[var(--surface-1)] border-[var(--accent-royal)] ring-2 ring-[var(--accent-cyan-border)]'
                    : 'w-40 lg:w-48 border-[var(--border-widget)] hover:border-[var(--border-strong)]'
                }`}
              >
                <Search className="w-3.5 h-3.5 text-[var(--accent-cyan)] shrink-0" />
                <input
                  ref={searchInputRef}
                  type="text"
                  maxLength={60}
                  value={searchQuery}
                  onFocus={() => setSearchFocused(true)}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari..."
                  aria-label="Cari di portal"
                  className="w-full bg-transparent text-xs font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Hapus kata kunci"
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {searchFocused && searchQuery.trim().length > 0 && (
                <div
                  role="listbox"
                  aria-label="Hasil pencarian cepat"
                  className="surface-overlay absolute right-0 mt-2 w-72 sm:w-80 rounded-2xl p-1.5 z-[40] animate-scale-fade"
                >
                  <span className="sr-only" aria-live="polite">
                    {instantSearchResults.length} hasil pencarian cepat
                  </span>

                  {instantSearchResults.length === 0 ? (
                    <div className="px-3 py-4 text-center space-y-2">
                      <p className="text-xs font-semibold text-[var(--text-muted)]">
                        Hasil tidak ditemukan.
                      </p>
                      {onOpenCommandPalette && (
                        <button
                          type="button"
                          onClick={() => {
                            setSearchFocused(false);
                            onOpenCommandPalette();
                          }}
                          className="text-[11px] font-extrabold text-[var(--accent-royal)] hover:underline cursor-pointer"
                        >
                          Cari semua
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-0.5 max-h-72 overflow-y-auto">
                      {instantSearchResults.map((res) => {
                        const IconComp = res.icon;
                        return (
                          <button
                            key={res.key}
                            type="button"
                            role="option"
                            onClick={res.onSelect}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                          >
                            <span className="w-7 h-7 rounded-lg badge-info flex items-center justify-center shrink-0">
                              <IconComp className="w-3.5 h-3.5" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                                  {res.title}
                                </span>
                                <span className="badge-indigo text-[9.5px] font-bold px-1.5 py-0.2 rounded shrink-0">
                                  {res.group}
                                </span>
                              </div>
                              <p className="text-[10.5px] text-[var(--text-muted)] truncate">
                                {res.sub}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Theme Switcher — Circular Reveal + Tooltip 350ms */}
            {onToggleTheme && (
              <div className="nav-tooltip-host">
                <button
                  type="button"
                  onClick={(e) => onToggleTheme(e)}
                  aria-label={isDark ? 'Ganti ke Mode Terang' : 'Ganti ke Mode Gelap'}
                  aria-pressed={isDark}
                  className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                >
                  {isDark ? (
                    <Sun key="sun" className="w-4 h-4 text-[#FBBF24] theme-icon-morph" />
                  ) : (
                    <Moon key="moon" className="w-4 h-4 text-[var(--accent-indigo)] theme-icon-morph" />
                  )}
                </button>
                <span role="tooltip" className="nav-tooltip-bubble">
                  {isDark ? 'Mode Terang' : 'Mode Gelap'}
                </span>
              </div>
            )}

            {/* Pusat Notifikasi & Tugas Aktif Terpadu */}
            <NotificationBell
              key={userEmail || 'guest'}
              userEmail={userEmail}
              userId={validUserId}
              isAdmin={isAdmin}
              activeTasks={activeTugasList}
              urgentTaskCount={urgentTugasCount}
              onOpenThread={isGuest ? undefined : onOpenThread}
              onNavigateTab={goTab}
              onOpenTask={handleOpenTaskDestination}
              onOpenLogin={() => (onOpenLogin ? onOpenLogin() : goTab('login'))}
            />

            {/* Auth / Profile Desktop */}
            {!isGuest ? (
              <div className="relative hidden md:block" ref={userMenuRef}>
                <button
                  type="button"
                  aria-expanded={userMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => {
                    setUserMenuOpen((prev) => !prev);
                    setManageMenuOpen(false);
                  }}
                  className="flex items-center gap-2 pl-1.5 pr-2.5 py-1.5 rounded-xl bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] transition-colors duration-150 active:scale-[0.98] cursor-pointer"
                >
                  <span className="relative inline-flex items-center justify-center w-7 h-7 overflow-hidden rounded-lg ring-2 ring-[#10B981]/65 shrink-0">
                    <SafeAvatar
                      src={avatarUrl}
                      alt={displayName}
                      className="w-full h-full object-cover block"
                      fallback={
                        <div className="w-full h-full bg-gradient-to-br from-[#38BDF8] to-[#2563EB] text-white font-extrabold text-xs flex items-center justify-center">
                          {initials}
                        </div>
                      }
                    />
                  </span>
                  <span className="text-xs font-bold text-[var(--text-primary)] max-w-[110px] truncate">
                    {displayName}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-[var(--text-muted)] transition-transform duration-150 ${
                      userMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {userMenuOpen && (
                  <div
                    role="menu"
                    className="surface-overlay absolute right-0 mt-2 w-52 rounded-2xl p-1.5 z-[40] animate-scale-fade"
                  >
                    <div className="px-3 py-2 mb-1 border-b border-[var(--border-widget)]">
                      <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                        {displayName}
                      </p>
                      <p className="text-[11px] font-semibold text-[var(--accent-indigo)] flex items-center gap-1 mt-0.5">
                        <Shield className="w-3 h-3" />
                        <span>
                          {isAdmin
                            ? 'Administrator'
                            : hasAdminAccess
                            ? 'Pengurus Kelas'
                            : 'Mahasiswa'}
                        </span>
                      </p>
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      onMouseEnter={() => handlePrefetch('profil')}
                      onClick={() => goTab('profil')}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                    >
                      <UserCircle2 className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>Profil</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setUserMenuOpen(false);
                        onLogout?.();
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] text-left transition-colors duration-150 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Keluar</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="hidden md:flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => (onOpenLogin ? onOpenLogin() : goTab('login'))}
                  className="btn-outline px-3.5 py-2 text-xs"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Masuk</span>
                </button>
                <button
                  type="button"
                  onClick={() => goTab('register')}
                  className="btn-primary tactile-btn px-3.5 py-2 text-xs"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Daftar</span>
                </button>
              </div>
            )}

            {/* Mobile Hamburger — Khusus Admin/Pengurus (Non-Admin memakai Mobile Capsule Dock) */}
            {hasAdminAccess && (
              <button
                type="button"
                aria-expanded={mobileOpen}
                onClick={() => setMobileOpen((prev) => !prev)}
                aria-label="Menu Navigasi"
                className="md:hidden w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
              >
                {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
            )}
          </div>
        </div>

        {/* Specular Gradient Bottom Line 1px */}
        <div aria-hidden="true" className="navbar-specular-line" />

        {/* Mobile Drawer Legacy — Khusus Admin/Pengurus */}
        {hasAdminAccess && mobileOpen && (
          <div className="md:hidden surface-overlay border-x-0 border-b-0 rounded-b-2xl px-4 py-4 space-y-3 animate-fade-in">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => goTab('beranda')}
                className={mobileTabClass(currentTab === 'beranda')}
              >
                <Home className="w-4 h-4" />
                <span>Beranda</span>
              </button>

              {canAccessForum && (
                <button
                  type="button"
                  onClick={() => goTab('forum')}
                  className={mobileTabClass(currentTab === 'forum')}
                >
                  <MessageSquare className="w-4 h-4" />
                  <span>Forum</span>
                </button>
              )}

              {isAdmin && (
                <>
                  <button
                    type="button"
                    onClick={() => goTab('jadwal')}
                    className={mobileTabClass(currentTab === 'jadwal')}
                  >
                    <Calendar className="w-4 h-4" />
                    <span>Jadwal</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => goTab('tugas')}
                    className={mobileTabClass(currentTab === 'tugas')}
                  >
                    <CheckSquare className="w-4 h-4" />
                    <span>Tugas</span>
                  </button>
                  {ADMIN_MANAGE_ITEMS.map((item) => {
                    const IconComp = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => goTab(item.id)}
                        className={mobileTabClass(currentTab === item.id)}
                      >
                        <IconComp className="w-4 h-4" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </>
              )}

              <button
                type="button"
                onClick={() => goTab('admin-panel')}
                className={mobileTabClass(currentTab === 'admin-panel')}
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Panel</span>
              </button>
            </div>

            <div className="pt-3 border-t border-[var(--border-widget)] grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => goTab('profil')}
                className="btn-ghost py-2.5 text-xs"
              >
                <UserCircle2 className="w-4 h-4 text-[var(--accent-cyan)]" />
                <span className="truncate">Profil</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onLogout?.();
                }}
                className="btn-danger py-2.5 text-xs"
              >
                <LogOut className="w-4 h-4" />
                <span>Keluar</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}