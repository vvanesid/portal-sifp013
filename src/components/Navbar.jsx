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
  PORTAL_IDENTITY,
  PORTAL_ROUTE_TITLES,
  readSecureStorageJson,
  resolveCanonicalDisplayName,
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
    aktifSmt = PORTAL_IDENTITY.activeSemester,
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

  // Inline Expanding Search Desktop (Search Expand GPU)
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchActiveIdx, setSearchActiveIdx] = useState(0);

  const userMenuRef = useRef(null);
  const userMenuBtnRef = useRef(null);
  const manageMenuRef = useRef(null);
  const manageMenuBtnRef = useRef(null);
  const mobileMenuBtnRef = useRef(null);
  const searchBoxRef = useRef(null);
  const searchTriggerBtnRef = useRef(null);
  const searchInputRef = useRef(null);
  const navTrackRef = useRef(null);
  const activePillRef = useRef(null);
  const ghostPillRef = useRef(null);
  const lastScrollYRef = useRef(0);
  const isCapsuleRef = useRef(false);
  const headroomHiddenRef = useRef(false);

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
    searchOpen || userMenuOpen || manageMenuOpen || mobileOpen;

  // Tap Pill Glide: ukur posisi tombol aktif di track tengah (GPU translate3d)
  const syncActivePill = useCallback(() => {
    const track = navTrackRef.current;
    const pill = activePillRef.current;
    if (!track || !pill) return;

    const activeEl = track.querySelector('[data-nav-active="true"]');
    if (!activeEl) {
      pill.style.opacity = '0';
      return;
    }

    const trackRect = track.getBoundingClientRect();
    const targetRect = activeEl.getBoundingClientRect();
    const left = targetRect.left - trackRect.left;
    pill.style.width = `${targetRect.width}px`;
    pill.style.transform = `translate3d(${left}px, 0, 0)`;
    pill.style.opacity = '1';
  }, []);

  useEffect(() => {
    syncActivePill();
    const track = navTrackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return undefined;

    const observer = new ResizeObserver(() => {
      syncActivePill();
    });
    observer.observe(track);
    return () => observer.disconnect();
  }, [syncActivePill, currentTab, canAccessForum, isAdmin, hasAdminAccess, isManageActive]);

  // Hover Ghost Pill berbasis ref (khusus desktop pointer presisi, 0 React re-render)
  const handleNavItemHover = useCallback((e) => {
    if (
      typeof window !== 'undefined' &&
      !window.matchMedia?.('(hover: hover) and (pointer: fine)').matches
    ) {
      return;
    }
    const track = navTrackRef.current;
    const pill = ghostPillRef.current;
    const target = e.currentTarget;
    if (!track || !pill || !target) return;
    const trackRect = track.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const left = targetRect.left - trackRect.left;
    pill.style.width = `${targetRect.width}px`;
    pill.style.transform = `translate3d(${left}px, 0, 0)`;
    pill.style.opacity = '1';
  }, []);

  const handleNavTrackLeave = useCallback(() => {
    const pill = ghostPillRef.current;
    if (pill) {
      pill.style.opacity = '0';
    }
  }, []);

  // Dynamic Scroll Morph (RAF + hysteresis >44px / <20px) & Smart Headroom di Forum
  useEffect(() => {
    let rafId = null;

    const evaluateScroll = () => {
      rafId = null;
      const y = window.scrollY || 0;
      const prevY = lastScrollYRef.current;
      lastScrollYRef.current = y;

      // Hysteresis untuk mencegah jitter di batas ambang
      if (!isCapsuleRef.current && y > 44) {
        isCapsuleRef.current = true;
        setIsCapsule(true);
      } else if (isCapsuleRef.current && y < 20) {
        isCapsuleRef.current = false;
        setIsCapsule(false);
      }

      const notifOpen = Boolean(document.querySelector('[data-notif-open="true"]'));
      if (isInteractiveOpen || notifOpen || y < 180) {
        if (headroomHiddenRef.current) {
          headroomHiddenRef.current = false;
          setHeadroomHidden(false);
        }
        return;
      }

      const delta = y - prevY;
      if (delta > 12 && (currentTab === 'forum' || y > 360)) {
        if (!headroomHiddenRef.current) {
          headroomHiddenRef.current = true;
          setHeadroomHidden(true);
        }
      } else if (delta < -8) {
        if (headroomHiddenRef.current) {
          headroomHiddenRef.current = false;
          setHeadroomHidden(false);
        }
      }
    };

    const onScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(evaluateScroll);
      }
    };

    evaluateScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
    };
  }, [currentTab, isInteractiveOpen]);

  // Fokus otomatis saat Inline Expanding Search dibuka
  useEffect(() => {
    if (!searchOpen) return undefined;
    const focusTimer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(focusTimer);
  }, [searchOpen]);

  // Reset indeks sorotan pencarian setiap kali kata kunci berubah
  useEffect(() => {
    setSearchActiveIdx(0);
  }, [searchQuery, searchOpen]);

  const goTab = useCallback(
    (tabId) => {
      setMobileOpen(false);
      setUserMenuOpen(false);
      setManageMenuOpen(false);
      setSearchOpen(false);
      setSearchQuery('');
      setSearchActiveIdx(0);
      const safeRoute = resolvePortalRouteId(tabId);
      if (!safeRoute) return;
      const navigatorFn = navigateToRoute || setActiveTab || ctxNavigateToRoute;
      navigatorFn?.(safeRoute);
    },
    [navigateToRoute, setActiveTab, ctxNavigateToRoute]
  );

  const handleLogoClick = useCallback(() => {
    if (typeof window !== 'undefined' && window.scrollY > 180) {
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
        setSearchOpen(false);
        setSearchQuery('');
      }
    };

    const handleKeyDown = (e) => {
      if (e.key !== 'Escape') return;

      if (userMenuOpen) {
        setUserMenuOpen(false);
        window.requestAnimationFrame(() => userMenuBtnRef.current?.focus());
      } else if (manageMenuOpen) {
        setManageMenuOpen(false);
        window.requestAnimationFrame(() => manageMenuBtnRef.current?.focus());
      } else if (mobileOpen) {
        setMobileOpen(false);
        window.requestAnimationFrame(() => mobileMenuBtnRef.current?.focus());
      } else if (searchOpen) {
        setSearchOpen(false);
        setSearchQuery('');
        window.requestAnimationFrame(() => searchTriggerBtnRef.current?.focus());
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
  }, [userMenuOpen, manageMenuOpen, mobileOpen, searchOpen]);

  // Hasil Instan Inline Expanding Search (Mode Tamu: 0 hasil forum & 0 kueri forum_threads)
  const instantSearchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!searchOpen || !q) return [];

    const results = [];

    const navCandidates = [
      { id: 'beranda', title: 'Beranda', sub: 'Jadwal & pengumuman', icon: Home },
      ...(canAccessForum
        ? [{ id: 'forum', title: 'Forum', sub: 'Diskusi kelas', icon: MessageSquare }]
        : []),
      ...(isAdmin
        ? [
            { id: 'jadwal', title: 'Jadwal', sub: 'Jadwal kuliah kelas', icon: Calendar },
            { id: 'tugas', title: 'Tugas', sub: 'Daftar & tenggat tugas', icon: CheckSquare },
            ...ADMIN_MANAGE_ITEMS.map((item) => ({
              id: item.id,
              title: item.label,
              sub: 'Kelola modul kelas',
              icon: item.icon,
            })),
          ]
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

    (Array.isArray(activeTugasList) ? activeTugasList : [])
      .filter((t) => {
        const judul = String(t?.judul || '').toLowerCase();
        const matkul = String(t?.matkul || '').toLowerCase();
        const kategori = String(t?.kategori || '').toLowerCase();
        return judul.includes(q) || matkul.includes(q) || kategori.includes(q);
      })
      .slice(0, 3)
      .forEach((t) => {
        results.push({
          key: `tgs-${t.id}`,
          group: 'Tugas',
          title: sanitizePlainText(t.judul || 'Tugas', { maxLen: 80 }),
          sub: sanitizePlainText(t.matkul || t.kategori || 'Umum', { maxLen: 60 }),
          icon: CheckSquare,
          onSelect: () => handleOpenTaskDestination(t.rawId || t.id),
        });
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
              setSearchOpen(false);
              setSearchQuery('');
              onOpenThread?.(t.id);
            },
          });
        });
    }

    return results.slice(0, 8);
  }, [
    searchOpen,
    searchQuery,
    canAccessForum,
    hasAdminAccess,
    isGuest,
    activeTugasList,
    matkulList,
    aktifSmt,
    isAdmin,
    goTab,
    handleOpenTaskDestination,
    onOpenThread,
  ]);

  const profilAvatar = profilMhs?.avatar_url;
  const authAvatar = authMeta?.avatar_url;

  const displayName = useMemo(
    () =>
      resolveCanonicalDisplayName(profilMhs, authMeta, userEmail, 'Mahasiswa', {
        maxLen: 28,
      }),
    [profilMhs, authMeta, userEmail]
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

  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);
  const activeContextLabel = PORTAL_ROUTE_TITLES[currentTab] || PORTAL_IDENTITY.shortLabel;

  const desktopTabClass = (isActive) =>
    `relative z-10 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold transition-colors duration-150 active:scale-95 cursor-pointer group/nav ${
      isActive
        ? 'text-[var(--accent-royal)]'
        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
    }`;

  const mobileTabClass = (isActive) =>
    `inline-flex items-center gap-2 min-h-[44px] px-3 py-2.5 rounded-xl text-xs font-bold transition-colors duration-150 active:scale-95 cursor-pointer ${
      isActive
        ? 'bg-[var(--accent-royal-soft)] text-[var(--accent-royal)] border border-[var(--accent-royal-border)]'
        : 'bg-[var(--surface-sub)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)]'
    }`;

  return (
    <>
      {/* Top Safe-Mask Terpisah (z-[29], pointer-events-none) di belakang Floating Capsule Navbar */}
      {isCapsule && !headroomHidden && (
        <div
          aria-hidden="true"
          className="portal-navbar-capsule-mask h-16 sm:h-[4.5rem]"
        />
      )}

      <header
        className={`sticky top-0 z-30 pt-safe navbar-headroom ${
          headroomHidden ? 'navbar-headroom-hidden' : ''
        } ${isCapsule ? 'pt-2 px-2.5 sm:px-5' : ''}`}
      >
        <div
          className={`relative text-[var(--text-primary)] navbar-morph-shell ${
            isCapsule
              ? 'max-w-6xl mx-auto portal-navbar-capsule'
              : 'w-full liquid-glass-nav border-b'
          }`}
        >
          <div
            className={`max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 px-safe flex items-center justify-between md:grid md:grid-cols-[1fr_auto_1fr] gap-3 ${
              isCapsule ? 'h-14' : 'h-16'
            }`}
          >
            {/* Kiri: Brand — Dynamic Context Swap + Smart Scroll-to-Top Logo SI */}
            <div className="flex items-center justify-start min-w-0">
              <button
                type="button"
                onClick={handleLogoClick}
                title={isCapsule ? 'Kembali ke atas' : 'Beranda'}
                aria-label={isCapsule ? 'Kembali ke atas halaman' : 'Ke Beranda'}
                className="flex items-center gap-2.5 min-h-[40px] group shrink-0 text-left cursor-pointer rounded-xl active:scale-95 transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]"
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
                    className="block text-[10px] font-semibold text-[var(--accent-cyan)] nav-context-swap truncate max-w-[128px]"
                  >
                    {isCapsule ? `↑ ${activeContextLabel}` : PORTAL_IDENTITY.shortLabel}
                  </span>
                </div>
              </button>
            </div>

            {/* Tengah: Desktop Nav — Dead-Center Track + Tap Pill Glide + Hover Ghost Pill */}
            <nav
              ref={navTrackRef}
              onMouseLeave={handleNavTrackLeave}
              className="relative hidden md:inline-flex items-center justify-center gap-0.5 p-1 rounded-full bg-[var(--surface-sub)] border border-[var(--border-widget)]"
              aria-label="Navigasi Utama"
            >
              {/* Active Tap Pill Glide */}
              <span
                ref={activePillRef}
                aria-hidden="true"
                style={{ top: '4px', bottom: '4px', opacity: 0 }}
                className="pointer-events-none absolute left-0 rounded-full bg-[var(--surface-1)] shadow-sm transition-[transform,width,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
              />

              {/* Hover Ghost Pill (Desktop Pointer Only) */}
              <span
                ref={ghostPillRef}
                aria-hidden="true"
                style={{ top: '4px', bottom: '4px', opacity: 0 }}
                className="nav-ghost-pill rounded-full"
              />

              <button
                type="button"
                data-nav-active={currentTab === 'beranda' ? 'true' : undefined}
                aria-current={currentTab === 'beranda' ? 'page' : undefined}
                onMouseEnter={handleNavItemHover}
                onClick={() => goTab('beranda')}
                className={desktopTabClass(currentTab === 'beranda')}
              >
                <Home className="w-3.5 h-3.5 group-hover/nav:scale-110 transition-transform duration-150" />
                <span>Beranda</span>
              </button>

              {canAccessForum && (
                <button
                  type="button"
                  data-nav-active={currentTab === 'forum' ? 'true' : undefined}
                  aria-current={currentTab === 'forum' ? 'page' : undefined}
                  onMouseEnter={(e) => {
                    handleNavItemHover(e);
                    handlePrefetch('forum');
                  }}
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
                    data-nav-active={currentTab === 'jadwal' ? 'true' : undefined}
                    aria-current={currentTab === 'jadwal' ? 'page' : undefined}
                    onMouseEnter={(e) => {
                      handleNavItemHover(e);
                      handlePrefetch('jadwal');
                    }}
                    onClick={() => goTab('jadwal')}
                    className={desktopTabClass(currentTab === 'jadwal')}
                  >
                    <Calendar className="w-3.5 h-3.5 group-hover/nav:scale-110 transition-transform duration-150" />
                    <span>Jadwal</span>
                  </button>

                  <button
                    type="button"
                    data-nav-active={currentTab === 'tugas' ? 'true' : undefined}
                    aria-current={currentTab === 'tugas' ? 'page' : undefined}
                    onMouseEnter={(e) => {
                      handleNavItemHover(e);
                      handlePrefetch('tugas');
                    }}
                    onClick={() => goTab('tugas')}
                    className={desktopTabClass(currentTab === 'tugas')}
                  >
                    <CheckSquare className="w-3.5 h-3.5 group-hover/nav:scale-110 transition-transform duration-150" />
                    <span>Tugas</span>
                  </button>

                  <div className="relative" ref={manageMenuRef}>
                    <button
                      ref={manageMenuBtnRef}
                      type="button"
                      data-nav-active={isManageActive ? 'true' : undefined}
                      aria-expanded={manageMenuOpen}
                      aria-haspopup="menu"
                      onMouseEnter={handleNavItemHover}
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
                        className="surface-overlay absolute left-0 mt-2 w-48 rounded-2xl p-1.5 z-[40] menu-origin-tl"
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
                  data-nav-active={currentTab === 'admin-panel' ? 'true' : undefined}
                  aria-current={currentTab === 'admin-panel' ? 'page' : undefined}
                  onMouseEnter={(e) => {
                    handleNavItemHover(e);
                    handlePrefetch('admin-panel');
                  }}
                  onClick={() => goTab('admin-panel')}
                  className={desktopTabClass(currentTab === 'admin-panel')}
                >
                  <ShieldCheck className="w-3.5 h-3.5 group-hover/nav:scale-110 transition-transform duration-150" />
                  <span>Panel</span>
                </button>
              )}
            </nav>

            {/* Kanan: Kontrol Seragam h-10 + Ghost Buttons + Chip Profil rounded-full */}
            <div className="flex items-center justify-end gap-1.5 sm:gap-2">
              {/* Tombol Cari Mobile hanya untuk Admin/Pengurus (Non-Admin di Mobile Capsule Dock) */}
              {onOpenCommandPalette && hasAdminAccess && (
                <button
                  type="button"
                  onClick={onOpenCommandPalette}
                  aria-label="Cari di portal"
                  className="sm:hidden w-10 h-10 rounded-full hover:bg-[var(--surface-sub)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                >
                  <Search className="w-4 h-4" />
                </button>
              )}

              {/* Desktop Inline Expanding Search (Search Expand GPU — Ghost Trigger -> Expanded Pill) */}
              <div ref={searchBoxRef} className="relative hidden sm:flex items-center">
                {!searchOpen ? (
                  <div className="nav-tooltip-host">
                    <button
                      ref={searchTriggerBtnRef}
                      type="button"
                      onClick={() => {
                        setSearchOpen(true);
                        setUserMenuOpen(false);
                        setManageMenuOpen(false);
                      }}
                      aria-label="Cari di portal"
                      aria-expanded={searchOpen}
                      className="w-10 h-10 rounded-full bg-transparent hover:bg-[var(--surface-sub)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                    >
                      <Search className="w-4 h-4" />
                    </button>
                    <span role="tooltip" className="nav-tooltip-bubble">
                      Cari
                    </span>
                  </div>
                ) : (
                  <div className="search-expand-open h-10 w-52 lg:w-60 flex items-center gap-2 px-3.5 rounded-full bg-[var(--surface-1)] border border-[var(--accent-royal)] ring-2 ring-[var(--accent-cyan-border)]">
                    <Search className="w-3.5 h-3.5 text-[var(--accent-cyan)] shrink-0" />
                    <input
                      ref={searchInputRef}
                      type="search"
                      inputMode="search"
                      enterKeyHint="search"
                      maxLength={60}
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowDown' && instantSearchResults.length > 0) {
                          e.preventDefault();
                          setSearchActiveIdx((prev) => (prev + 1) % instantSearchResults.length);
                        } else if (e.key === 'ArrowUp' && instantSearchResults.length > 0) {
                          e.preventDefault();
                          setSearchActiveIdx(
                            (prev) =>
                              (prev - 1 + instantSearchResults.length) %
                              instantSearchResults.length
                          );
                        } else if (e.key === 'Enter' && searchQuery.trim().length > 0) {
                          e.preventDefault();
                          const chosen =
                            instantSearchResults[searchActiveIdx] || instantSearchResults[0];
                          if (chosen) {
                            chosen.onSelect();
                          } else if (onOpenCommandPalette) {
                            setSearchOpen(false);
                            setSearchQuery('');
                            onOpenCommandPalette();
                          }
                        }
                      }}
                      placeholder="Cari..."
                      aria-label="Cari di portal"
                      className="w-full bg-transparent text-base md:text-xs font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (searchQuery) {
                          setSearchQuery('');
                          searchInputRef.current?.focus();
                        } else {
                          setSearchOpen(false);
                        }
                      }}
                      aria-label={searchQuery ? 'Hapus kata kunci' : 'Tutup pencarian'}
                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {searchOpen && searchQuery.trim().length > 0 && (
                  <div
                    role="listbox"
                    aria-label="Hasil pencarian cepat"
                    className="surface-overlay absolute right-0 top-full mt-2 w-72 sm:w-80 rounded-2xl p-1.5 z-[40] menu-origin-tr"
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
                              setSearchOpen(false);
                              setSearchQuery('');
                              onOpenCommandPalette();
                            }}
                            className="text-[11px] font-extrabold text-[var(--accent-royal)] hover:underline cursor-pointer"
                          >
                            Cari semua
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-0.5 max-h-72 overflow-y-auto overscroll-contain">
                        {instantSearchResults.map((res, idx) => {
                          const IconComp = res.icon;
                          const isSelected = idx === searchActiveIdx;
                          return (
                            <button
                              key={res.key}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              onMouseEnter={() => setSearchActiveIdx(idx)}
                              onClick={res.onSelect}
                              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left transition-colors duration-150 cursor-pointer ${
                                isSelected
                                  ? 'bg-[var(--accent-royal-soft)] text-[var(--accent-royal)]'
                                  : 'hover:bg-[var(--surface-sub)] text-[var(--text-primary)]'
                              }`}
                            >
                              <span className="w-7 h-7 rounded-lg badge-info flex items-center justify-center shrink-0">
                                <IconComp className="w-3.5 h-3.5" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-bold truncate">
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

              {/* Theme Switcher — Ghost Button h-10 tanpa border permanen */}
              {onToggleTheme && (
                <div className="nav-tooltip-host">
                  <button
                    type="button"
                    onClick={(e) => onToggleTheme(e)}
                    aria-label={isDark ? 'Ganti ke Mode Terang' : 'Ganti ke Mode Gelap'}
                    aria-pressed={isDark}
                    className="w-10 h-10 rounded-full bg-transparent hover:bg-[var(--surface-sub)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                  >
                    {isDark ? (
                      <Sun key="sun" className="w-4 h-4 text-[#FBBF24] theme-icon-morph" />
                    ) : (
                      <Moon key="moon" className="w-4 h-4 theme-icon-morph" />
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

              {/* Tombol Keluar khusus Mobile / PWA Non-Admin (< md; Admin/Pengurus di Mobile Drawer agar bebas overflow 360px) */}
              {!isGuest && !hasAdminAccess && (
                <button
                  type="button"
                  onClick={() => onLogout?.()}
                  aria-label="Keluar dari akun"
                  title="Keluar"
                  className="md:hidden w-10 h-10 rounded-full bg-transparent hover:bg-[var(--status-danger-bg)] text-[var(--status-danger-text)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              )}

              {/* Pemisah vertikal tipis 1px sebelum chip profil / tombol auth (Desktop) */}
              <span
                aria-hidden="true"
                className="hidden md:block w-px h-5 bg-[var(--border-widget)] mx-0.5 shrink-0"
              />

              {/* Auth / Profile (Desktop Chip Profil; di Mobile non-admin Profil/Masuk berada di Mobile Capsule Dock) */}
              {!isGuest ? (
                <div className="relative hidden md:block" ref={userMenuRef}>
                  <button
                    ref={userMenuBtnRef}
                    type="button"
                    aria-label="Menu akun"
                    aria-expanded={userMenuOpen}
                    aria-haspopup="menu"
                    onClick={() => {
                      setUserMenuOpen((prev) => !prev);
                      setManageMenuOpen(false);
                    }}
                    className="h-10 flex items-center gap-2 pl-1 pr-3 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] transition-colors duration-150 active:scale-[0.98] cursor-pointer"
                  >
                    <span className="relative shrink-0 inline-flex items-center justify-center">
                      <span className="aspect-square h-8 w-8 shrink-0 overflow-hidden rounded-full block">
                        <SafeAvatar
                          src={avatarUrl}
                          alt={displayName}
                          className="block h-full w-full object-cover object-center rounded-full"
                          fallback={
                            <span className="w-full h-full bg-gradient-to-br from-[#38BDF8] to-[#2563EB] text-white font-extrabold text-xs flex items-center justify-center rounded-full">
                              {initials}
                            </span>
                          }
                        />
                      </span>
                      <span
                        aria-hidden="true"
                        className="w-2 h-2 rounded-full bg-[#10B981] glow-dot-emerald absolute bottom-0 right-0"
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
                      className="surface-overlay absolute right-0 mt-2 w-52 rounded-2xl p-1.5 z-[40] menu-origin-tr"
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
                    className="btn-outline h-10 px-4 text-xs rounded-full"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Masuk</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => goTab('register')}
                    className="btn-primary tactile-btn h-10 px-4 text-xs rounded-full"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Daftar</span>
                  </button>
                </div>
              )}

              {/* Mobile Hamburger — Khusus Admin/Pengurus */}
              {hasAdminAccess && (
                <button
                  ref={mobileMenuBtnRef}
                  type="button"
                  aria-expanded={mobileOpen}
                  onClick={() => setMobileOpen((prev) => !prev)}
                  aria-label="Menu Navigasi"
                  className="md:hidden w-10 h-10 rounded-full hover:bg-[var(--surface-sub)] text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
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
            <nav
              aria-label="Menu Navigasi Pengelola"
              className="md:hidden surface-overlay border-x-0 border-b-0 rounded-b-2xl px-4 py-4 space-y-3 max-h-[75dvh] overflow-y-auto overscroll-contain animate-fade-in"
            >
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  aria-current={currentTab === 'beranda' ? 'page' : undefined}
                  onClick={() => goTab('beranda')}
                  className={mobileTabClass(currentTab === 'beranda')}
                >
                  <Home className="w-4 h-4" />
                  <span>Beranda</span>
                </button>

                {canAccessForum && (
                  <button
                    type="button"
                    aria-current={currentTab === 'forum' ? 'page' : undefined}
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
                      aria-current={currentTab === 'jadwal' ? 'page' : undefined}
                      onClick={() => goTab('jadwal')}
                      className={mobileTabClass(currentTab === 'jadwal')}
                    >
                      <Calendar className="w-4 h-4" />
                      <span>Jadwal</span>
                    </button>
                    <button
                      type="button"
                      aria-current={currentTab === 'tugas' ? 'page' : undefined}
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
                          aria-current={currentTab === item.id ? 'page' : undefined}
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
                  aria-current={currentTab === 'admin-panel' ? 'page' : undefined}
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
                  aria-current={currentTab === 'profil' ? 'page' : undefined}
                  onClick={() => goTab('profil')}
                  className="btn-ghost min-h-[44px] py-2.5 text-xs"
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
                  className="btn-danger min-h-[44px] py-2.5 text-xs"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Keluar</span>
                </button>
              </div>
            </nav>
          )}
        </div>
      </header>
    </>
  );
}