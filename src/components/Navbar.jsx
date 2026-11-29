import { useState, useRef, useEffect } from 'react';
import { Menu, X, ChevronDown, Dices, ShieldAlert, LogOut } from 'lucide-react';

export default function Navbar({ activeTab, setActiveTab, userEmail, isAdmin, onLogout }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    };
    window.addEventListener('click', handleClickOutside);
    return () => window.removeEventListener('click', handleClickOutside);
  }, []);

  const navItems = [
    { id: 'beranda', label: 'Beranda' },
    { id: 'jadwal', label: 'Jadwal' },
    { id: 'matkul', label: 'Mata Kuliah' },
    { id: 'kegiatan', label: 'Kegiatan' },
  ];

  const handleSelectTab = (id) => {
    setActiveTab(id);
    setMobileOpen(false);
    setDropdownOpen(false);
  };

  return (
    <nav className="unpam-blue shadow-lg text-white sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16">
          {/* Logo & Badge */}
          <div
            onClick={() => handleSelectTab('beranda')}
            className="flex items-center gap-2 cursor-pointer"
          >
            <span className="font-bold text-xl tracking-wider text-white">SIFP013</span>
            <span className="text-xs unpam-yellow px-2 py-0.5 rounded font-bold">UNPAM</span>
          </div>

          {/* Tombol Hamburger Mobile */}
          <div className="flex items-center md:hidden">
            <button
              onClick={() => setMobileOpen(!mobileOpen)}
              className="text-white p-2 rounded-lg bg-blue-900 hover:bg-blue-800 transition"
            >
              {mobileOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
            </button>
          </div>

          {/* Menu Desktop */}
          <div className="hidden md:flex items-center space-x-2">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => handleSelectTab(item.id)}
                className={`px-3 py-2 text-sm transition cursor-pointer ${
                  activeTab === item.id
                    ? 'border-b-2 border-white font-bold text-white'
                    : 'text-blue-200 hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}

            {/* Dropdown Lainnya */}
            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setDropdownOpen(!dropdownOpen)}
                className={`px-3 py-2 text-sm transition flex items-center gap-1 cursor-pointer ${
                  activeTab === 'randomlist'
                    ? 'border-b-2 border-white font-bold text-white'
                    : 'text-blue-200 hover:text-white'
                }`}
              >
                <span>Lainnya</span>
                <ChevronDown className="w-4 h-4" />
              </button>

              {dropdownOpen && (
                <div className="absolute right-0 mt-2 w-48 bg-white rounded-xl shadow-xl py-1.5 text-gray-800 border border-gray-100 z-50">
                  <button
                    onClick={() => handleSelectTab('randomlist')}
                    className="w-full text-left px-4 py-2.5 text-sm hover:bg-purple-50 text-purple-700 font-bold flex items-center gap-2 cursor-pointer"
                  >
                    <Dices className="w-4 h-4" />
                    <span>Randomizer</span>
                  </button>
                </div>
              )}
            </div>

            {isAdmin && (
              <button
                onClick={() => handleSelectTab('admin-panel')}
                className={`px-3 py-2 text-sm transition font-bold flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'admin-panel'
                    ? 'border-b-2 border-red-400 text-white'
                    : 'text-red-300 hover:text-white'
                }`}
              >
                <ShieldAlert className="w-4 h-4" />
                <span>Admin Panel</span>
              </button>
            )}

            {/* Info User & Logout */}
            <div className="ml-4 pl-4 border-l border-blue-800 flex items-center gap-3">
              <span className="text-xs text-blue-200 max-w-[160px] truncate">{userEmail}</span>
              <button
                onClick={onLogout}
                className="text-xs bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg font-medium transition flex items-center gap-1.5 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Keluar</span>
              </button>
            </div>
          </div>
        </div>

        {/* Menu Dropdown Mobile */}
        {mobileOpen && (
          <div className="md:hidden pb-4 space-y-1 border-t border-blue-800 pt-3 animate-fade-in">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => handleSelectTab(item.id)}
                className={`block w-full text-left px-3 py-2 rounded-lg text-sm transition ${
                  activeTab === item.id
                    ? 'bg-blue-800 font-bold text-white'
                    : 'text-blue-100 hover:bg-blue-800'
                }`}
              >
                {item.label}
              </button>
            ))}

            <div className="border-t border-blue-800/60 my-1 pt-1">
              <p className="px-3 py-1 text-[11px] font-bold text-yellow-400 uppercase tracking-wider">
                Lainnya
              </p>
              <button
                onClick={() => handleSelectTab('randomlist')}
                className="w-full text-left px-3 py-2 rounded-lg text-sm text-purple-200 hover:bg-blue-800 transition flex items-center gap-2"
              >
                <Dices className="w-4 h-4" />
                <span>Randomizer Kelompok</span>
              </button>
            </div>

            {isAdmin && (
              <button
                onClick={() => handleSelectTab('admin-panel')}
                className="w-full text-left px-3 py-2 rounded-lg text-sm text-red-300 font-bold hover:bg-blue-800 transition flex items-center gap-2"
              >
                <ShieldAlert className="w-4 h-4" />
                <span>Admin Panel</span>
              </button>
            )}

            <div className="border-t border-blue-800 pt-3 mt-2 flex justify-between items-center px-3">
              <span className="text-xs text-blue-300 truncate max-w-[190px]">{userEmail}</span>
              <button
                onClick={onLogout}
                className="text-xs bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg font-medium transition flex items-center gap-1"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Keluar</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </nav>
  );
}