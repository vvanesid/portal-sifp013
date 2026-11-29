import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { Menu, X, LogOut, ChevronDown, UserCircle2, ShieldCheck } from 'lucide-react';

export default function Navbar({ activeTab, setActiveTab, userEmail, isAdmin, onLogout }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [pendingTugasCount, setPendingTugasCount] = useState(0);
  const dropdownRef = useRef(null);

  const fetchUserAndBadges = async () => {
    if (!userEmail) return;

    const [{ data: mhsData }, { data: setSmt }, { data: tugasData }] = await Promise.all([
      isAdmin
        ? Promise.resolve({ data: null })
        : supabase.from('mahasiswa').select('nama').ilike('email', userEmail.trim()).maybeSingle(),
      supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
      supabase.from('tugas_kuliah').select('id, semester'),
    ]);

    if (isAdmin) {
      setDisplayName('Admin');
    } else if (mhsData?.nama) {
      const shortName = mhsData.nama.trim().split(/\s+/).slice(0, 2).join(' ');
      setDisplayName(shortName);
    } else {
      setDisplayName(userEmail.split('@')[0]);
    }

    if (tugasData) {
      const aktifSmt = Number(setSmt?.data?.aktif) || 3;
      const doneIds = JSON.parse(localStorage.getItem(`tugas_done_${userEmail}`) || '[]');
      const belumSelesai = tugasData.filter(
        (t) => Number(t.semester) === aktifSmt && !doneIds.includes(t.id)
      ).length;
      setPendingTugasCount(belumSelesai);
    }
  };

  useEffect(() => {
    fetchUserAndBadges();

    const channel = supabase
      .channel(`navbar-badges-${Date.now()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tugas_kuliah' }, fetchUserAndBadges)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pengaturan' }, fetchUserAndBadges)
      .subscribe();

    // Sinkron langsung saat mahasiswa mencentang tugas selesai di halaman Tugas
    const handleTugasChanged = () => fetchUserAndBadges();
    window.addEventListener('tugas-status-changed', handleTugasChanged);

    return () => {
      window.removeEventListener('tugas-status-changed', handleTugasChanged);
      supabase.removeChannel(channel);
    };
  }, [userEmail, isAdmin]);

  // Tutup dropdown otomatis saat klik di luar menu
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const primaryMenus = [
    { id: 'beranda', label: 'Beranda' },
    { id: 'jadwal', label: 'Jadwal' },
    { id: 'kegiatan', label: 'Kegiatan' },
  ];

  const secondaryMenus = [
    { id: 'forum', label: 'Forum & Kisi-Kisi' },
    { id: 'tugas', label: 'Tugas & Deadline', badge: pendingTugasCount },
    { id: 'presensi', label: 'Tracker Presensi' },
    { id: 'matkul', label: 'Mata Kuliah' },
    { id: 'kas', label: 'Kas Kelas' },
    { id: 'anggota', label: 'Anggota Kelas' },
    { id: 'randomlist', label: 'Randomizer' },
  ];

  const handleNav = (id) => {
    setActiveTab(id);
    setMobileOpen(false);
    setMoreOpen(false);
  };

  const userLabel = displayName || (isAdmin ? 'Admin' : userEmail?.split('@')[0] || 'Profil');

  return (
    <nav className="unpam-blue text-white shadow-md sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Brand Kelas SIFP013 */}
          <button
            onClick={() => handleNav('beranda')}
            className="flex items-center gap-2.5 text-left cursor-pointer shrink-0"
          >
            <div className="w-9 h-9 rounded-xl unpam-yellow flex items-center justify-center font-extrabold text-sm shadow-sm">
              SI
            </div>
            <div>
              <span className="font-extrabold text-base tracking-wide block leading-none">
                PORTAL SIFP013
              </span>
              <span className="text-[11px] text-blue-200 block mt-0.5">
                Sistem Informasi • UNPAM
              </span>
            </div>
          </button>

          {/* Desktop Navigation */}
          <div className="hidden md:flex items-center gap-1.5">
            {primaryMenus.map((m) => (
              <button
                key={m.id}
                onClick={() => handleNav(m.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  activeTab === m.id
                    ? 'bg-white text-blue-950 shadow-sm'
                    : 'text-blue-100 hover:bg-white/10'
                }`}
              >
                {m.label}
              </button>
            ))}

            {/* Dropdown Fitur Lainnya + Badge Notifikasi Tugas */}
            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setMoreOpen((prev) => !prev)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer ${
                  secondaryMenus.some((s) => s.id === activeTab)
                    ? 'bg-white text-blue-950 shadow-sm'
                    : 'text-blue-100 hover:bg-white/10'
                }`}
              >
                <span>Lainnya</span>
                {pendingTugasCount > 0 && (
                  <span className="bg-red-500 text-white text-[10px] font-extrabold px-1.5 py-0.2 rounded-full leading-tight shadow-sm">
                    {pendingTugasCount}
                  </span>
                )}
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform duration-200 ${
                    moreOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {moreOpen && (
                <div className="absolute right-0 mt-2 w-52 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 z-50 text-gray-800 animate-fade-in">
                  {secondaryMenus.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => handleNav(s.id)}
                      className={`w-full text-left px-4 py-2.5 text-xs font-bold transition flex items-center justify-between cursor-pointer ${
                        activeTab === s.id
                          ? 'bg-blue-50 text-blue-800'
                          : 'hover:bg-gray-50 text-gray-700'
                      }`}
                    >
                      <span>{s.label}</span>
                      {s.badge > 0 && (
                        <span className="bg-red-500 text-white text-[10px] font-extrabold px-1.5 py-0.5 rounded-full">
                          {s.badge}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {isAdmin && (
              <button
                onClick={() => handleNav('admin-panel')}
                className={`px-3 py-2 rounded-xl text-xs font-extrabold transition inline-flex items-center gap-1 cursor-pointer ${
                  activeTab === 'admin-panel'
                    ? 'bg-red-600 text-white shadow-sm'
                    : 'bg-red-900/70 text-red-100 hover:bg-red-700'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Admin</span>
              </button>
            )}

            {/* Pemisah + Chip Nama User & Profil + Logout */}
            <div className="h-6 w-px bg-white/20 mx-1.5" />

            <button
              onClick={() => handleNav('profil')}
              title="Buka Profil & Pengaturan Akun"
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition inline-flex items-center gap-2 cursor-pointer ${
                activeTab === 'profil'
                  ? 'bg-yellow-400 text-blue-950 shadow-sm'
                  : 'bg-white/10 hover:bg-white/20 text-white border border-white/15'
              }`}
            >
              <UserCircle2 className="w-4 h-4 shrink-0" />
              <span className="max-w-[120px] truncate">{userLabel}</span>
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded font-extrabold ${
                  activeTab === 'profil'
                    ? 'bg-blue-950 text-yellow-300'
                    : 'bg-white/15 text-blue-100'
                }`}
              >
                Profil
              </span>
            </button>

            <button
              onClick={onLogout}
              title={`Keluar (${userEmail})`}
              className="p-2 rounded-xl bg-white/10 hover:bg-red-600 text-white transition cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>

          {/* Mobile Menu Button */}
          <div className="md:hidden flex items-center gap-2">
            <button
              onClick={() => handleNav('profil')}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 ${
                activeTab === 'profil'
                  ? 'bg-yellow-400 text-blue-950'
                  : 'bg-white/10 text-white border border-white/15'
              }`}
            >
              <UserCircle2 className="w-4 h-4" />
              <span className="max-w-[90px] truncate">{userLabel}</span>
            </button>

            <button
              onClick={() => setMobileOpen(!mobileOpen)}
              className="relative p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer"
            >
              {mobileOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
              {!mobileOpen && pendingTugasCount > 0 && (
                <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-extrabold w-4 h-4 rounded-full flex items-center justify-center">
                  {pendingTugasCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Dropdown */}
      {mobileOpen && (
        <div className="md:hidden px-4 pt-3 pb-4 space-y-2 bg-blue-950 border-t border-blue-800">
          <div className="text-[11px] font-bold uppercase tracking-wider text-blue-300 px-2">
            Menu Utama
          </div>
          <div className="space-y-1">
            {primaryMenus.map((item) => (
              <button
                key={item.id}
                onClick={() => handleNav(item.id)}
                className={`block w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-bold transition ${
                  activeTab === item.id
                    ? 'bg-white text-blue-950'
                    : 'text-blue-100 hover:bg-white/10'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="text-[11px] font-bold uppercase tracking-wider text-blue-300 px-2 pt-2">
            Akademik & Komunitas
          </div>
          <div className="space-y-1">
            {secondaryMenus.map((item) => (
              <button
                key={item.id}
                onClick={() => handleNav(item.id)}
                className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-bold transition flex items-center justify-between ${
                  activeTab === item.id
                    ? 'bg-white text-blue-950'
                    : 'text-blue-100 hover:bg-white/10'
                }`}
              >
                <span>{item.label}</span>
                {item.badge > 0 && (
                  <span className="bg-red-500 text-white text-xs font-extrabold px-2 py-0.5 rounded-full">
                    {item.badge}
                  </span>
                )}
              </button>
            ))}
          </div>

          {isAdmin && (
            <button
              onClick={() => handleNav('admin-panel')}
              className={`block w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-extrabold mt-2 ${
                activeTab === 'admin-panel' ? 'bg-red-600 text-white' : 'bg-red-900/70 text-red-100'
              }`}
            >
              Admin Panel
            </button>
          )}

          {/* Card Profil & Logout di Mobile */}
          <div className="pt-3 mt-2 border-t border-blue-800 flex items-center justify-between gap-2 px-1">
            <button
              onClick={() => handleNav('profil')}
              className="flex items-center gap-2 text-left min-w-0 flex-1 bg-white/10 hover:bg-white/15 px-3 py-2 rounded-xl"
            >
              <UserCircle2 className="w-5 h-5 text-yellow-300 shrink-0" />
              <div className="min-w-0">
                <span className="text-xs font-bold text-white block truncate">{userLabel}</span>
                <span className="text-[10px] text-blue-300 block truncate">
                  Profil & Ubah Data (OTP)
                </span>
              </div>
            </button>

            <button
              onClick={onLogout}
              className="text-xs font-bold bg-red-600 hover:bg-red-700 text-white px-3.5 py-2.5 rounded-xl inline-flex items-center gap-1.5 shrink-0"
            >
              <LogOut className="w-4 h-4" />
              <span>Keluar</span>
            </button>
          </div>
        </div>
      )}
    </nav>
  );
}