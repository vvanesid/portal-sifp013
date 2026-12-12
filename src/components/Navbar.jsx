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
} from 'lucide-react';
import { usePortalData } from '../context/PortalContext';
import { sanitizeAvatarUrl, sanitizePlainText } from '../utils/portalUtils';
import NotificationBell from './NotificationBell';
import SafeAvatar from './SafeAvatar';

const PENDING_QUICK_MODAL_KEY = 'sifp013_pending_quick_modal';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ADMIN_MANAGE_ITEMS = [
  { id: 'matkul', label: 'Mata Kuliah', icon: BookOpen },
  { id: 'anggota', label: 'Data Mahasiswa', icon: Users },
  { id: 'randomizer', label: 'Acak Kelompok', icon: Dices },
  { id: 'kegiatan', label: 'Kegiatan & Event', icon: Tent },
];

export default function Navbar({
  activeTab = 'beranda',
  setActiveTab,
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
  } = usePortalData() || {};

  const [mobileOpen, setMobileOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [manageMenuOpen, setManageMenuOpen] = useState(false);

  const userMenuRef = useRef(null);
  const manageMenuRef = useRef(null);

  const isGuest = !userEmail;
  const validUserId =
    userId && UUID_PATTERN.test(String(userId).trim()) ? String(userId).trim() : null;
  const forumEnabled =
    typeof isFiturAktif === 'function' ? isFiturAktif('modul_forum') : true;

  const goTab = useCallback(
    (tabId) => {
      setMobileOpen(false);
      setUserMenuOpen(false);
      setManageMenuOpen(false);
      setActiveTab?.(tabId);
    },
    [setActiveTab]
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
  const isManageActive = ADMIN_MANAGE_ITEMS.some((item) => item.id === activeTab);

  const tabButtonClass = (isActive) =>
    `inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
      isActive
        ? 'bg-sky-500/15 text-sky-300 border border-sky-400/35 shadow-sm'
        : 'text-slate-300 hover:text-white hover:bg-white/5 border border-transparent'
    }`;

  return (
    <header className="sticky top-0 z-40 bg-[#0A1326]/95 backdrop-blur-xl border-b border-sky-500/20 text-slate-100">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-2">
        {/* Brand */}
        <button
          type="button"
          onClick={() => goTab('beranda')}
          className="flex items-center gap-2.5 group shrink-0 text-left cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-sky-400 to-blue-600 p-[1px] shadow-md shadow-sky-500/20">
            <div className="w-full h-full rounded-[11px] bg-[#0A1326] flex items-center justify-center font-black text-xs tracking-tight text-sky-300 group-hover:text-white transition-colors">
              SI
            </div>
          </div>
          <div className="leading-tight">
            <span className="block text-sm font-extrabold tracking-wide text-white">
              {kodeKelas}
            </span>
            <span className="block text-[10px] font-medium text-sky-300/80">
              Sistem Informasi UNPAM
            </span>
          </div>
        </button>

        {/* Desktop Nav */}
        <nav className="hidden md:flex items-center gap-1" aria-label="Navigasi Utama">
          <button
            type="button"
            onClick={() => goTab('beranda')}
            className={tabButtonClass(activeTab === 'beranda')}
          >
            <Home className="w-3.5 h-3.5" />
            <span>Beranda</span>
          </button>

          {(forumEnabled || isAdmin) && (
            <button
              type="button"
              onMouseEnter={() => prefetchTab?.('forum')}
              onClick={() => goTab('forum')}
              className={tabButtonClass(activeTab === 'forum')}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Forum</span>
            </button>
          )}

          {isAdmin && (
            <>
              <button
                type="button"
                onMouseEnter={() => prefetchTab?.('jadwal')}
                onClick={() => goTab('jadwal')}
                className={tabButtonClass(activeTab === 'jadwal')}
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>Jadwal</span>
              </button>

              <button
                type="button"
                onMouseEnter={() => prefetchTab?.('tugas')}
                onClick={() => goTab('tugas')}
                className={tabButtonClass(activeTab === 'tugas')}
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
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                </button>

                {manageMenuOpen && (
                  <div
                    role="menu"
                    className="absolute left-0 mt-2 w-48 rounded-2xl bg-[#0D1830] border border-sky-500/25 shadow-2xl shadow-black/40 py-1.5 z-50"
                  >
                    {ADMIN_MANAGE_ITEMS.map((item) => {
                      const IconComp = item.icon;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="menuitem"
                          onMouseEnter={() => prefetchTab?.(item.id)}
                          onClick={() => goTab(item.id)}
                          className={`w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-left cursor-pointer ${
                            activeTab === item.id
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'text-slate-200 hover:bg-white/5 hover:text-sky-300'
                          }`}
                        >
                          <IconComp className="w-3.5 h-3.5 text-sky-400" />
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
              onMouseEnter={() => prefetchTab?.('admin-panel')}
              onClick={() => goTab('admin-panel')}
              className={tabButtonClass(activeTab === 'admin-panel')}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Panel</span>
            </button>
          )}
        </nav>

        {/* Right Controls */}
        <div className="flex items-center gap-2">
          {/* Quick Search / Command Palette */}
          {onOpenCommandPalette && (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              title="Cari cepat"
              aria-label="Cari cepat"
              className="hidden sm:inline-flex items-center gap-2 px-2.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              <Search className="w-3.5 h-3.5 text-sky-400" />
              <span className="hidden lg:inline">Cari...</span>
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
            onOpenThread={onOpenThread}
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
                className="flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 transition-colors cursor-pointer"
              >
                <SafeAvatar
                  src={avatarUrl}
                  alt={displayName}
                  className="w-7 h-7 rounded-lg object-cover border border-sky-400/40 shrink-0"
                  fallback={
                    <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-sky-400 to-blue-600 text-[#0A1326] font-extrabold text-xs flex items-center justify-center shrink-0">
                      {initials}
                    </div>
                  }
                />
                <span className="text-xs font-semibold text-slate-100 max-w-[110px] truncate">
                  {displayName}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {userMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-2 w-56 rounded-2xl bg-[#0D1830] border border-sky-500/25 shadow-2xl shadow-black/40 py-1.5 z-50"
                >
                  <div className="px-3.5 py-2 border-b border-white/10">
                    <p className="text-xs font-bold text-white truncate">{displayName}</p>
                    <p className="text-[11px] text-sky-300/80 flex items-center gap-1 mt-0.5">
                      <Shield className="w-3 h-3" />
                      {isAdmin
                        ? 'Admin Utama'
                        : hasAdminAccess
                        ? 'Pengurus Kelas'
                        : `Mahasiswa ${kodeKelas}`}
                    </p>
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    onMouseEnter={() => prefetchTab?.('profil')}
                    onClick={() => goTab('profil')}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-white/5 hover:text-sky-300 text-left cursor-pointer"
                  >
                    <UserCircle2 className="w-3.5 h-3.5" />
                    <span>Profil Saya</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setUserMenuOpen(false);
                      onLogout?.();
                    }}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/10 text-left cursor-pointer"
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
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold text-slate-200 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 transition-colors cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Masuk</span>
              </button>
              <button
                type="button"
                onClick={() => goTab('register')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold text-[#0A1326] bg-sky-400 hover:bg-sky-300 transition-colors shadow-sm shadow-sky-500/20 cursor-pointer"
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
            className="md:hidden p-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 cursor-pointer"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="md:hidden border-t border-white/10 bg-[#0A1326] px-4 py-4 space-y-2">
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => goTab('beranda')}
              className={tabButtonClass(activeTab === 'beranda')}
            >
              <Home className="w-4 h-4" />
              <span>Beranda</span>
            </button>

            {(forumEnabled || isAdmin) && (
              <button
                type="button"
                onClick={() => goTab('forum')}
                className={tabButtonClass(activeTab === 'forum')}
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
                  className={tabButtonClass(activeTab === 'jadwal')}
                >
                  <Calendar className="w-4 h-4" />
                  <span>Jadwal</span>
                </button>
                <button
                  type="button"
                  onClick={() => goTab('tugas')}
                  className={tabButtonClass(activeTab === 'tugas')}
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
                      className={tabButtonClass(activeTab === item.id)}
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
                className={tabButtonClass(activeTab === 'admin-panel')}
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Panel Pengelola</span>
              </button>
            )}
          </div>

          <div className="pt-3 border-t border-white/10 flex flex-col gap-2">
            {!isGuest ? (
              <>
                <button
                  type="button"
                  onClick={() => goTab('profil')}
                  className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-white/5 text-xs font-bold text-slate-100 cursor-pointer"
                >
                  <UserCircle2 className="w-4 h-4 text-sky-400" />
                  <span>Profil ({displayName})</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    onLogout?.();
                  }}
                  className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs font-bold text-rose-300 cursor-pointer"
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
                  className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-white/5 border border-white/10 text-xs font-bold text-slate-100 cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Masuk</span>
                </button>
                <button
                  type="button"
                  onClick={() => goTab('register')}
                  className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-sky-400 text-xs font-bold text-[#0A1326] cursor-pointer"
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