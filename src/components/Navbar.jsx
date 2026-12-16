import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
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
} from 'lucide-react';
import { usePortalData } from '../context/PortalContext';
import {
  resolvePortalRouteId,
  sanitizeAvatarUrl,
  sanitizePlainText,
} from '../utils/portalUtils';
import NotificationBell from './NotificationBell';
import SafeAvatar from './SafeAvatar';

const PENDING_QUICK_MODAL_KEY = 'sifp013_pending_quick_modal';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ADMIN_MANAGE_ITEMS = [
  { id: 'matkul', label: 'Mata Kuliah', icon: BookOpen },
  { id: 'anggota', label: 'Data Mahasiswa', icon: Users },
  { id: 'randomizer', label: 'Acak Kelompok', icon: Dices },
  { id: 'kegiatan', label: 'Kegiatan', icon: Tent },
];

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
    prefetchTab,
    isFiturAktif,
    activeTugasList = [],
    urgentTugasCount = 0,
    navigateToRoute: ctxNavigateToRoute,
  } = usePortalData() || {};

  const [mobileOpen, setMobileOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [manageMenuOpen, setManageMenuOpen] = useState(false);

  const userMenuRef = useRef(null);
  const manageMenuRef = useRef(null);

  const isGuest = !userEmail;
  const isDark = theme === 'dark';
  const currentTab = resolvePortalRouteId(activeTab) || 'beranda';
  const validUserId =
    userId && UUID_PATTERN.test(String(userId).trim()) ? String(userId).trim() : null;
  const forumEnabled =
    typeof isFiturAktif === 'function' ? isFiturAktif('modul_forum') : true;
  const canAccessForum = !isGuest && (forumEnabled || isAdmin);

  const goTab = useCallback(
    (tabId) => {
      setMobileOpen(false);
      setUserMenuOpen(false);
      setManageMenuOpen(false);
      const safeRoute = resolvePortalRouteId(tabId);
      if (!safeRoute) return;
      const navigatorFn = navigateToRoute || setActiveTab || ctxNavigateToRoute;
      navigatorFn?.(safeRoute);
    },
    [navigateToRoute, setActiveTab, ctxNavigateToRoute]
  );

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
    };

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setUserMenuOpen(false);
        setManageMenuOpen(false);
        setMobileOpen(false);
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
  const isManageActive = ADMIN_MANAGE_ITEMS.some((item) => item.id === currentTab);

  const tabButtonClass = (isActive) =>
    `inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold transition-all duration-200 active:scale-[0.97] cursor-pointer ${
      isActive
        ? 'bg-sky-500/14 dark:bg-sky-400/16 text-[#0284C7] dark:text-[#7DD3FC] border border-sky-500/30 dark:border-sky-400/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]'
        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)]/75 border border-transparent'
    }`;

  return (
    <header className="sticky top-0 z-40 liquid-glass-nav border-b text-[var(--text-primary)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-2">
        {/* Brand */}
        <button
          type="button"
          onClick={() => goTab('beranda')}
          className="flex items-center gap-2.5 group shrink-0 text-left cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#38BDF8] to-[#0284C7] p-[1px] shadow-sm shadow-sky-500/25">
            <div className="w-full h-full rounded-[11px] bg-[#0A1326] flex items-center justify-center font-black text-xs tracking-tight text-[#7DD3FC] group-hover:text-white transition-colors">
              SI
            </div>
          </div>
          <div className="leading-tight">
            <span className="block text-sm font-extrabold tracking-wide text-[var(--text-primary)]">
              {kodeKelas}
            </span>
            <span className="block text-[10px] font-semibold text-[#0284C7] dark:text-[#7DD3FC]/85">
              Sistem Informasi UNPAM
            </span>
          </div>
        </button>

        {/* Desktop Nav */}
        <nav className="hidden md:flex items-center gap-1" aria-label="Navigasi Utama">
          <button
            type="button"
            onClick={() => goTab('beranda')}
            className={tabButtonClass(currentTab === 'beranda')}
          >
            <Home className="w-3.5 h-3.5" />
            <span>Beranda</span>
          </button>

          {canAccessForum && (
            <button
              type="button"
              onMouseEnter={() => handlePrefetch('forum')}
              onClick={() => goTab('forum')}
              className={tabButtonClass(currentTab === 'forum')}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Forum</span>
            </button>
          )}

          {isAdmin && (
            <>
              <button
                type="button"
                onMouseEnter={() => handlePrefetch('jadwal')}
                onClick={() => goTab('jadwal')}
                className={tabButtonClass(currentTab === 'jadwal')}
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>Jadwal</span>
              </button>

              <button
                type="button"
                onMouseEnter={() => handlePrefetch('tugas')}
                onClick={() => goTab('tugas')}
                className={tabButtonClass(currentTab === 'tugas')}
              >
                <CheckSquare className="w-3.5 h-3.5" />
                <span>Tugas</span>
              </button>

              {/* Dropdown Kelola Kelas */}
              <div className="relative" ref={manageMenuRef}>
                <button
                  type="button"
                  aria-expanded={manageMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => {
                    setManageMenuOpen((prev) => !prev);
                    setUserMenuOpen(false);
                  }}
                  className={tabButtonClass(isManageActive)}
                >
                  <span>Kelola</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-[var(--text-muted)] transition-transform duration-200 ${
                      manageMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {manageMenuOpen && (
                  <div
                    role="menu"
                    className="liquid-glass-strong absolute left-0 mt-2 w-48 rounded-2xl p-1.5 z-50 animate-fade-in"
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
                          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-left transition-colors cursor-pointer ${
                            isItemActive
                              ? 'bg-sky-500/15 text-[#0284C7] dark:text-[#7DD3FC]'
                              : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]/80'
                          }`}
                        >
                          <IconComp className="w-3.5 h-3.5 text-[#0EA5E9] dark:text-[#38BDF8]" />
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
              onMouseEnter={() => handlePrefetch('admin-panel')}
              onClick={() => goTab('admin-panel')}
              className={tabButtonClass(currentTab === 'admin-panel')}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Panel</span>
            </button>
          )}
        </nav>

        {/* Right Controls */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          {/* Quick Search / Command Palette */}
          {onOpenCommandPalette && (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              title="Cari cepat (Ctrl+K)"
              aria-label="Cari cepat"
              className="hidden sm:inline-flex items-center gap-2 px-2.5 py-2 rounded-xl bg-[var(--bg-muted)]/75 hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Search className="w-3.5 h-3.5 text-[#0EA5E9] dark:text-[#38BDF8]" />
              <span className="hidden lg:inline font-medium">Cari...</span>
            </button>
          )}

          {/* Theme Switcher (Light / Dark Mode) */}
          {onToggleTheme && (
            <button
              type="button"
              onClick={onToggleTheme}
              title={isDark ? 'Ganti ke Mode Terang' : 'Ganti ke Mode Gelap'}
              aria-label={isDark ? 'Ganti ke Mode Terang' : 'Ganti ke Mode Gelap'}
              aria-pressed={isDark}
              className="w-9 h-9 rounded-xl bg-[var(--bg-muted)]/75 hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[#0EA5E9] dark:hover:text-[#38BDF8] flex items-center justify-center transition-all duration-200 active:scale-95 cursor-pointer"
            >
              {isDark ? (
                <Sun className="w-4 h-4 text-amber-300" />
              ) : (
                <Moon className="w-4 h-4 text-[#0284C7]" />
              )}
            </button>
          )}

          {/* Pusat Notifikasi & Tugas Aktif Terpadu (Auth & Mode Tamu) */}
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
                className="flex items-center gap-2 pl-1.5 pr-2.5 py-1.5 rounded-xl bg-[var(--bg-muted)]/75 hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] transition-colors cursor-pointer"
              >
                <SafeAvatar
                  src={avatarUrl}
                  alt={displayName}
                  className="w-7 h-7 rounded-lg object-cover border border-[#38BDF8]/40 shrink-0"
                  fallback={
                    <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-[#38BDF8] to-[#0284C7] text-[#060A14] font-extrabold text-xs flex items-center justify-center shrink-0">
                      {initials}
                    </div>
                  }
                />
                <span className="text-xs font-bold text-[var(--text-primary)] max-w-[110px] truncate">
                  {displayName}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-[var(--text-muted)] transition-transform duration-200 ${
                    userMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {userMenuOpen && (
                <div
                  role="menu"
                  className="liquid-glass-strong absolute right-0 mt-2 w-56 rounded-2xl p-1.5 z-50 animate-fade-in"
                >
                  <div className="px-3 py-2 mb-1 border-b border-[var(--border-subtle)]">
                    <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                      {displayName}
                    </p>
                    <p className="text-[11px] font-semibold text-[#0284C7] dark:text-[#7DD3FC] flex items-center gap-1 mt-0.5">
                      <Shield className="w-3 h-3" />
                      <span>
                        {isAdmin
                          ? 'Administrator'
                          : hasAdminAccess
                          ? 'Pengurus Kelas'
                          : `Mahasiswa ${kodeKelas}`}
                      </span>
                    </p>
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    onMouseEnter={() => handlePrefetch('profil')}
                    onClick={() => goTab('profil')}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-muted)]/80 text-left transition-colors cursor-pointer"
                  >
                    <UserCircle2 className="w-3.5 h-3.5 text-[#0EA5E9] dark:text-[#38BDF8]" />
                    <span>Profil Saya</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setUserMenuOpen(false);
                      onLogout?.();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-rose-600 dark:text-rose-300 hover:bg-rose-500/12 text-left transition-colors cursor-pointer"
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
                className="btn-ghost px-3.5 py-2 text-xs"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Masuk</span>
              </button>
              <button
                type="button"
                onClick={() => goTab('register')}
                className="btn-primary px-3.5 py-2 text-xs"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Daftar</span>
              </button>
            </div>
          )}

          {/* Mobile Hamburger */}
          <button
            type="button"
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label="Menu Navigasi"
            className="md:hidden w-9 h-9 rounded-xl bg-[var(--bg-muted)]/75 hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[var(--text-primary)] flex items-center justify-center transition-colors cursor-pointer"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer — Liquid Glass */}
      {mobileOpen && (
        <div className="md:hidden liquid-glass-strong border-t border-x-0 border-b-0 px-4 py-4 space-y-3 animate-fade-in">
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => goTab('beranda')}
              className={tabButtonClass(currentTab === 'beranda')}
            >
              <Home className="w-4 h-4" />
              <span>Beranda</span>
            </button>

            {canAccessForum && (
              <button
                type="button"
                onClick={() => goTab('forum')}
                className={tabButtonClass(currentTab === 'forum')}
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
                  className={tabButtonClass(currentTab === 'jadwal')}
                >
                  <Calendar className="w-4 h-4" />
                  <span>Jadwal</span>
                </button>
                <button
                  type="button"
                  onClick={() => goTab('tugas')}
                  className={tabButtonClass(currentTab === 'tugas')}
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
                      className={tabButtonClass(currentTab === item.id)}
                    >
                      <IconComp className="w-4 h-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </>
            )}

            {hasAdminAccess && (
              <button
                type="button"
                onClick={() => goTab('admin-panel')}
                className={tabButtonClass(currentTab === 'admin-panel')}
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Panel</span>
              </button>
            )}
          </div>

          <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-col gap-2">
            {!isGuest ? (
              <>
                <button
                  type="button"
                  onClick={() => goTab('profil')}
                  className="btn-ghost justify-start px-3.5 py-2.5 text-xs"
                >
                  <UserCircle2 className="w-4 h-4 text-[#0EA5E9] dark:text-[#38BDF8]" />
                  <span className="truncate">Profil ({displayName})</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    onLogout?.();
                  }}
                  className="btn-danger justify-start px-3.5 py-2.5 text-xs"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Keluar</span>
                </button>
              </>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => (onOpenLogin ? onOpenLogin() : goTab('login'))}
                  className="btn-ghost py-2.5 text-xs"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Masuk</span>
                </button>
                <button
                  type="button"
                  onClick={() => goTab('register')}
                  className="btn-primary py-2.5 text-xs"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Daftar</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}