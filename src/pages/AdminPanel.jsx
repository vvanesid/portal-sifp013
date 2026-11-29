import { useState } from 'react';
import {
  CalendarDays,
  BookOpen,
  CalendarRange,
  Users,
  KeyRound,
  Settings,
  CheckSquare,
  Wallet,
  Award,
} from 'lucide-react';
import AdminMakrab from '../components/admin/AdminMakrab';
import AdminAkademik from '../components/admin/AdminAkademik';
import AdminMahasiswa from '../components/admin/AdminMahasiswa';
import AdminFiturKelas from '../components/admin/AdminFiturKelas';

export default function AdminPanel({ showAlert, showConfirm }) {
  const [activeView, setActiveView] = useState('menu');

  const menuCards = [
    {
      id: 'kegiatan',
      title: 'Kelola Kegiatan',
      desc: 'Agenda kelas, status event & makrab',
      icon: <CalendarDays className="w-8 h-8 text-green-600" />,
      hoverBorder: 'hover:border-green-500',
    },
    {
      id: 'tugas',
      title: 'Tugas & Deadline',
      desc: 'Input tugas kuliah & link pengumpulan',
      icon: <CheckSquare className="w-8 h-8 text-orange-600" />,
      hoverBorder: 'hover:border-orange-500',
    },
    {
      id: 'kas',
      title: 'Kas Kelas',
      desc: 'Mutasi kas masuk/keluar & iuran anggota',
      icon: <Wallet className="w-8 h-8 text-emerald-600" />,
      hoverBorder: 'hover:border-emerald-500',
    },
    {
      id: 'matkul',
      title: 'Mata Kuliah',
      desc: 'Kelola daftar matkul & modul pertemuan',
      icon: <BookOpen className="w-8 h-8 text-yellow-600" />,
      hoverBorder: 'hover:border-yellow-500',
    },
    {
      id: 'jadwal',
      title: 'Jadwal Kuliah',
      desc: 'Kelola roster matkul & buka semester baru',
      icon: <CalendarRange className="w-8 h-8 text-indigo-600" />,
      hoverBorder: 'hover:border-indigo-500',
    },
    {
      id: 'pengurus',
      title: 'Pengurus Kelas',
      desc: 'Atur struktur KM, sekretaris & bendahara',
      icon: <Award className="w-8 h-8 text-purple-600" />,
      hoverBorder: 'hover:border-purple-500',
    },
    {
      id: 'mhs',
      title: 'Data Mahasiswa',
      desc: 'Kelola daftar anggota kelas SIFP013',
      icon: <Users className="w-8 h-8 text-blue-600" />,
      hoverBorder: 'hover:border-blue-500',
    },
    {
      id: 'akun',
      title: 'Kelola Akun Login',
      desc: 'Reset password & unlink akun mahasiswa',
      icon: <KeyRound className="w-8 h-8 text-teal-600" />,
      hoverBorder: 'hover:border-teal-500',
    },
    {
      id: 'settings',
      title: 'Pengaturan Kelas',
      desc: 'Atur semester berjalan pada portal',
      icon: <Settings className="w-8 h-8 text-gray-600" />,
      hoverBorder: 'hover:border-gray-500',
    },
  ];

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden mb-6 animate-fade-in">
      <div className="bg-red-800 p-6 text-white flex flex-col sm:flex-row justify-between items-center gap-4">
        <div>
          <h2 className="text-2xl font-bold">Dashboard Admin</h2>
          <p className="text-sm text-red-200 mt-1">Control Panel Kelas SIFP013</p>
        </div>
        <span className="bg-red-950 px-4 py-1.5 rounded-full text-xs font-bold border border-red-500 shadow-inner">
          🔴 ADMIN MODE
        </span>
      </div>

      <div className="p-6">
        {activeView === 'menu' && (
          <div>
            <h3 className="text-lg font-bold text-gray-800 mb-4 border-l-4 border-red-600 pl-3">
              Pilih Menu Pengelolaan
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {menuCards.map((card) => (
                <button
                  key={card.id}
                  onClick={() => setActiveView(card.id)}
                  className={`flex flex-col items-center justify-center p-5 bg-white border border-gray-200 rounded-2xl shadow-sm hover:shadow-md ${card.hoverBorder} transition text-center group cursor-pointer`}
                >
                  <div className="mb-2.5 group-hover:scale-110 transition duration-300">
                    {card.icon}
                  </div>
                  <span className="font-bold text-gray-800 text-base">{card.title}</span>
                  <span className="text-xs text-gray-500 mt-1">{card.desc}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {activeView === 'kegiatan' && (
          <AdminMakrab
            onBack={() => setActiveView('menu')}
            showAlert={showAlert}
            showConfirm={showConfirm}
          />
        )}

        {(activeView === 'tugas' || activeView === 'kas' || activeView === 'pengurus') && (
          <AdminFiturKelas
            key={activeView}
            initialView={activeView}
            onBack={() => setActiveView('menu')}
            showAlert={showAlert}
            showConfirm={showConfirm}
          />
        )}

        {(activeView === 'matkul' || activeView === 'jadwal') && (
          <AdminAkademik
            key={activeView}
            initialView={activeView}
            onBack={() => setActiveView('menu')}
            showAlert={showAlert}
            showConfirm={showConfirm}
          />
        )}

        {(activeView === 'mhs' || activeView === 'akun' || activeView === 'settings') && (
          <AdminMahasiswa
            key={activeView}
            initialView={activeView}
            onBack={() => setActiveView('menu')}
            showAlert={showAlert}
            showConfirm={showConfirm}
          />
        )}
      </div>
    </div>
  );
}