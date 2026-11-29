import { useState } from 'react';
import { Menu, X, LogOut, ChevronDown } from 'lucide-react';

export default function Navbar({ activeTab, setActiveTab, userEmail, isAdmin, onLogout }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const primaryMenus = [
    { id: 'beranda', label: 'Beranda' },
    { id: 'jadwal', label: 'Jadwal' },
    { id: 'matkul', label: 'Mata Kuliah' },
    { id: 'tugas', label: 'Tugas' },
    { id: 'kegiatan', label: 'Kegiatan' },
  ];

  const secondaryMenus = [
    { id: 'kas', label: 'Kas Kelas' },
    { id: 'anggota', label: 'Anggota Kelas' },
    { id: 'randomlist', label: 'Randomizer' },
    { id: 'profil', label: 'Profil & OTP' },
  ];

  const handleNav = (id) => {
    setActiveTab(id);
    setMobileOpen(false);
    setMoreOpen(false);
  };

  return (
    <nav className="unpam-blue text-white shadow-md sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Brand Kelas SIFP013 */}
          <button
            onClick={() => handleNav('beranda')}
            className="flex items-center gap-2.5 text-left cursor-pointer"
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
          <div className="hidden md:flex items-center space-x-1">
            {primaryMenus.map((m) => (
              <button
                key={m.id}
                onClick={() => handleNav(m.id)}
                className={`px-3 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  activeTab === m.id
                    ? 'bg-white text-blue-950 shadow-sm'
                    : 'text-blue-100 hover:bg-white/10'
                }`}
              >
                {m.label}
              </button>
            ))}

            {/* Dropdown Lainnya */}
            <div className="relative">
              <button
                onClick={() => setMoreOpen(!moreOpen)}
                className={`px-3 py-2 rounded-xl text-xs font-bold transition inline-flex items-center gap-1 cursor-pointer ${
                  secondaryMenus.some((s) => s.id === activeTab)
                    ? 'bg-white text-blue-950 shadow-sm'
                    : 'text-blue-100 hover:bg-white/10'
                }`}
              >
                <span>Lainnya</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </button>

              {moreOpen && (
                <div className="absolute right-0 mt-2 w-44 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 z-50 text-gray-800">
                  {secondaryMenus.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => handleNav(s.id)}
                      className={`w-full text-left px-4 py-2 text-xs font-bold transition cursor-pointer ${
                        activeTab === s.id
                          ? 'bg-blue-50 text-blue-800'
                          : 'hover:bg-gray-50 text-gray-700'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {isAdmin && (
              <button
                onClick={() => handleNav('admin-panel')}
                className={`px-3 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
                  activeTab === 'admin-panel'
                    ? 'bg-red-600 text-white shadow-sm'
                    : 'bg-red-900/70 text-red-100 hover:bg-red-700'
                }`}
              >
                Admin Panel
              </button>
            )}

            <button
              onClick={onLogout}
              title={`Keluar (${userEmail})`}
              className="ml-2 p-2 rounded-xl bg-white/10 hover:bg-red-600 text-white transition cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>

          {/* Mobile Menu Button */}
          <div className="md:hidden">
            <button
              onClick={() => setMobileOpen(!mobileOpen)}
              className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer"
            >
              {mobileOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Dropdown */}
      {mobileOpen && (
        <div className="md:hidden px-4 pt-2 pb-4 space-y-1.5 bg-blue-950 border-t border-blue-800">
          {[...primaryMenus, ...secondaryMenus].map((item) => (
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

          {isAdmin && (
            <button
              onClick={() => handleNav('admin-panel')}
              className={`block w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-extrabold ${
                activeTab === 'admin-panel' ? 'bg-red-600 text-white' : 'bg-red-900/70 text-red-100'
              }`}
            >
              Admin Panel
            </button>
          )}

          <div className="pt-2 border-t border-blue-800 flex items-center justify-between px-2">
            <span className="text-xs text-blue-300 truncate">{userEmail}</span>
            <button
              onClick={onLogout}
              className="text-xs font-bold bg-red-600 text-white px-3 py-1.5 rounded-lg inline-flex items-center gap-1"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Keluar</span>
            </button>
          </div>
        </div>
      )}
    </nav>
  );
}