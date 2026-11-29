import { useEffect, useState } from 'react';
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
  Shield,
  Plus,
  Trash2,
  ArrowLeft,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import AdminMakrab from '../components/admin/AdminMakrab';
import AdminAkademik from '../components/admin/AdminAkademik';
import AdminMahasiswa from '../components/admin/AdminMahasiswa';
import AdminFiturKelas from '../components/admin/AdminFiturKelas';

const ROLE_OPTIONS = [
  {
    id: 'panitia',
    label: 'Panitia Kegiatan',
    desc: 'Kelola detail, status & perlengkapan pada kegiatan yang ditugaskan',
    badgeCls: 'bg-green-100 text-green-800 border-green-200',
  },
  {
    id: 'bendahara',
    label: 'Bendahara',
    desc: 'Kelola kas masuk/keluar & iuran anggota',
    badgeCls: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  },
  {
    id: 'sekretaris',
    label: 'Sekretaris / PJ Akademik',
    desc: 'Kelola tugas kuliah, jadwal & modul mata kuliah',
    badgeCls: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  },
];

function RoleDelegationManager({ onBack, showAlert, showConfirm }) {
  const [rolesList, setRolesList] = useState([]);
  const [mahasiswaList, setMahasiswaList] = useState([]);
  const [kegiatanList, setKegiatanList] = useState([]);
  const [selectedNim, setSelectedNim] = useState('');
  const [selectedRole, setSelectedRole] = useState('panitia');
  const [selectedKegiatanId, setSelectedKegiatanId] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const fetchData = async () => {
    const [rolesRes, mhsRes, kegRes] = await Promise.all([
      supabase
        .from('user_roles')
        .select('*, kegiatan ( id, nama, status )')
        .order('created_at', { ascending: false }),
      supabase.from('mahasiswa').select('nim, nama, email').order('nama', { ascending: true }),
      supabase.from('kegiatan').select('id, nama, status').order('nama', { ascending: true }),
    ]);
    if (rolesRes.data) setRolesList(rolesRes.data);
    if (mhsRes.data) setMahasiswaList(mhsRes.data);
    if (kegRes.data) {
      setKegiatanList(kegRes.data);
      if (!selectedKegiatanId && kegRes.data.length > 0) {
        setSelectedKegiatanId(kegRes.data[0].id);
      }
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchData();
  }, []);

  const handleAssignRole = async (e) => {
    e.preventDefault();
    const mhs = mahasiswaList.find((m) => m.nim === selectedNim);
    if (!mhs) return showAlert('Pilih mahasiswa terlebih dahulu!', 'error');

    const resolvedEmail = (mhs.email || `${mhs.nim}@sifp013.com`).trim().toLowerCase();
    const targetKegiatanId =
      selectedRole === 'panitia' ? selectedKegiatanId || null : null;

    setSaving(true);
    const { error } = await supabase.from('user_roles').insert([
      {
        user_email: resolvedEmail,
        nim: mhs.nim,
        nama: mhs.nama,
        role: selectedRole,
        kegiatan_id: targetKegiatanId,
      },
    ]);
    setSaving(false);

    if (error) {
      if (error.code === '23505') {
        return showAlert('Mahasiswa tersebut sudah terdaftar pada peran & kegiatan ini.', 'error');
      }
      return showAlert('Gagal menambahkan peran: ' + error.message, 'error');
    }

    setSelectedNim('');
    fetchData();
    const kegName =
      selectedRole === 'panitia'
        ? kegiatanList.find((k) => k.id === targetKegiatanId)?.nama || 'Semua Kegiatan'
        : selectedRole;
    showAlert(`Berhasil menetapkan ${mhs.nama} sebagai ${kegName}!`, 'sukses');
  };

  const handleRevokeRole = (item) => {
    const scopeLabel = item.kegiatan?.nama ? ` (${item.kegiatan.nama})` : '';
    showConfirm(
      `Cabut hak akses "${item.role}${scopeLabel}" dari ${item.nama || item.user_email}?`,
      async () => {
        await supabase.from('user_roles').delete().eq('id', item.id);
        fetchData();
      }
    );
  };

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-gray-200">
        <div>
          <h3 className="text-lg font-bold text-gray-800">Delegasi Hak Akses & Panitia</h3>
          <p className="text-xs text-gray-500">
            Tunjuk panitia spesifik untuk tiap kegiatan baru/mendatang maupun pengurus tetap kelas.
          </p>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="px-3.5 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Kembali</span>
        </button>
      </div>

      <form
        onSubmit={handleAssignRole}
        className="p-4 bg-gray-50 rounded-2xl border border-gray-200 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
      >
        <div>
          <label className="block text-xs font-bold text-gray-700 mb-1">Pilih Mahasiswa</label>
          <select
            value={selectedNim}
            onChange={(e) => setSelectedNim(e.target.value)}
            className="w-full px-3 py-2 bg-white border border-gray-300 rounded-xl text-xs font-semibold"
          >
            <option value="">-- Pilih Anggota Kelas --</option>
            {mahasiswaList.map((m) => (
              <option key={m.nim} value={m.nim}>
                {m.nama} ({m.nim})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-700 mb-1">Peran / Kewenangan</label>
          <select
            value={selectedRole}
            onChange={(e) => setSelectedRole(e.target.value)}
            className="w-full px-3 py-2 bg-white border border-gray-300 rounded-xl text-xs font-bold text-blue-900"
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
            <label className="block text-xs font-bold text-gray-700 mb-1">Target Kegiatan</label>
            <select
              value={selectedKegiatanId}
              onChange={(e) => setSelectedKegiatanId(e.target.value)}
              className="w-full px-3 py-2 bg-white border border-gray-300 rounded-xl text-xs font-bold text-green-800"
            >
              <option value="">Semua Kegiatan (Koordinator Umum)</option>
              {kegiatanList.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.nama} {k.status ? `(${k.status})` : ''}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="text-[11px] text-gray-500 pb-2">
            Berlaku untuk seluruh modul {selectedRole === 'bendahara' ? 'Kas Kelas' : 'Akademik'}.
          </div>
        )}

        <button
          type="submit"
          disabled={saving}
          className="bg-blue-900 hover:bg-blue-950 text-white font-bold px-4 py-2 rounded-xl text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer h-[34px]"
        >
          <Plus className="w-4 h-4" />
          <span>{saving ? 'Menyimpan...' : 'Berikan Akses'}</span>
        </button>
      </form>

      {loading ? (
        <p className="text-xs text-gray-400 text-center py-4">Memuat daftar panitia...</p>
      ) : rolesList.length === 0 ? (
        <div className="p-8 text-center border-2 border-dashed border-gray-200 rounded-2xl text-xs text-gray-500">
          Belum ada mahasiswa yang diberi peran delegasi khusus.
        </div>
      ) : (
        <div className="overflow-x-auto border border-gray-200 rounded-2xl">
          <table className="w-full text-left text-xs">
            <thead className="bg-gray-50 text-gray-600 uppercase border-b border-gray-200">
              <tr>
                <th className="px-4 py-3">Mahasiswa</th>
                <th className="px-4 py-3">Email Akun</th>
                <th className="px-4 py-3">Peran & Ruang Lingkup Kegiatan</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rolesList.map((item) => {
                const roleMeta = ROLE_OPTIONS.find((r) => r.id === item.role);
                return (
                  <tr key={item.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 font-bold text-gray-800">
                      {item.nama || '-'}{' '}
                      {item.nim && <span className="text-gray-400 font-normal">({item.nim})</span>}
                    </td>
                    <td className="px-4 py-3 text-gray-600">{item.user_email}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2.5 py-0.5 rounded-full font-bold border ${
                            roleMeta?.badgeCls || 'bg-gray-100 text-gray-700'
                          }`}
                        >
                          {roleMeta?.label || item.role}
                        </span>
                        {item.role === 'panitia' && (
                          <span className="px-2.5 py-0.5 rounded-full font-bold bg-amber-50 text-amber-800 border border-amber-200">
                            {item.kegiatan?.nama || 'Semua Kegiatan'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleRevokeRole(item)}
                        className="text-red-600 hover:bg-red-50 px-2.5 py-1 rounded-lg font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Cabut</span>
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

export default function AdminPanel({ isAdmin = true, userRoles = [], showAlert, showConfirm }) {
  const [activeView, setActiveView] = useState('menu');

  const roleNames = Array.from(new Set(userRoles.map((r) => r.role)));
  const panitiaScopes = userRoles
    .filter((r) => r.role === 'panitia')
    .map((r) => r.kegiatan_nama || 'Semua Kegiatan');

  const menuCards = [
    {
      id: 'kegiatan',
      title: 'Kelola Kegiatan',
      desc:
        !isAdmin && panitiaScopes.length > 0
          ? `Event Anda: ${panitiaScopes.join(', ')}`
          : 'Agenda kelas, status event & makrab',
      icon: <CalendarDays className="w-8 h-8 text-green-600" />,
      hoverBorder: 'hover:border-green-500',
      roles: ['panitia'],
    },
    {
      id: 'tugas',
      title: 'Tugas & Deadline',
      desc: 'Input tugas kuliah & link pengumpulan',
      icon: <CheckSquare className="w-8 h-8 text-orange-600" />,
      hoverBorder: 'hover:border-orange-500',
      roles: ['sekretaris'],
    },
    {
      id: 'kas',
      title: 'Kas Kelas',
      desc: 'Mutasi kas masuk/keluar & iuran anggota',
      icon: <Wallet className="w-8 h-8 text-emerald-600" />,
      hoverBorder: 'hover:border-emerald-500',
      roles: ['bendahara'],
    },
    {
      id: 'matkul',
      title: 'Mata Kuliah',
      desc: 'Kelola daftar matkul & modul pertemuan',
      icon: <BookOpen className="w-8 h-8 text-yellow-600" />,
      hoverBorder: 'hover:border-yellow-500',
      roles: ['sekretaris'],
    },
    {
      id: 'jadwal',
      title: 'Jadwal Kuliah',
      desc: 'Kelola roster matkul & buka semester baru',
      icon: <CalendarRange className="w-8 h-8 text-indigo-600" />,
      hoverBorder: 'hover:border-indigo-500',
      roles: ['sekretaris'],
    },
    {
      id: 'pengurus',
      title: 'Pengurus Kelas',
      desc: 'Atur struktur KM, sekretaris & bendahara',
      icon: <Award className="w-8 h-8 text-purple-600" />,
      hoverBorder: 'hover:border-purple-500',
      roles: [],
    },
    {
      id: 'roles',
      title: 'Hak Akses & Panitia',
      desc: 'Tunjuk panitia per kegiatan & pengurus kelas',
      icon: <Shield className="w-8 h-8 text-rose-600" />,
      hoverBorder: 'hover:border-rose-500',
      roles: [],
    },
    {
      id: 'mhs',
      title: 'Data Mahasiswa',
      desc: 'Kelola daftar anggota kelas SIFP013',
      icon: <Users className="w-8 h-8 text-blue-600" />,
      hoverBorder: 'hover:border-blue-500',
      roles: [],
    },
    {
      id: 'akun',
      title: 'Kelola Akun Login',
      desc: 'Reset password & unlink akun mahasiswa',
      icon: <KeyRound className="w-8 h-8 text-teal-600" />,
      hoverBorder: 'hover:border-teal-500',
      roles: [],
    },
    {
      id: 'settings',
      title: 'Pengaturan Kelas',
      desc: 'Atur semester berjalan pada portal',
      icon: <Settings className="w-8 h-8 text-gray-600" />,
      hoverBorder: 'hover:border-gray-500',
      roles: [],
    },
  ];

  const allowedCards = isAdmin
    ? menuCards
    : menuCards.filter((card) => card.roles.some((r) => roleNames.includes(r)));

  const allowedIds = allowedCards.map((c) => c.id);
  const safeActiveView =
    activeView === 'menu' || allowedIds.includes(activeView) ? activeView : 'menu';

  const headerBadgeText = isAdmin
    ? '🔴 ADMIN MODE'
    : `🟢 ${userRoles
        .map((r) => (r.role === 'panitia' ? `PANITIA: ${r.kegiatan_nama || 'UMUM'}` : r.role))
        .join(' • ')}`;

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden mb-6 animate-fade-in">
      <div
        className={`${
          isAdmin ? 'bg-red-800' : 'bg-blue-900'
        } p-6 text-white flex flex-col sm:flex-row justify-between items-center gap-4`}
      >
        <div>
          <h2 className="text-2xl font-bold">
            {isAdmin ? 'Dashboard Admin' : 'Panel Pengurus & Panitia'}
          </h2>
          <p className="text-sm text-white/80 mt-1">Control Panel Kelas SIFP013</p>
        </div>
        <span
          className={`${
            isAdmin
              ? 'bg-red-950 border-red-500'
              : 'bg-blue-950 border-blue-400 uppercase'
          } px-4 py-1.5 rounded-full text-xs font-bold border shadow-inner`}
        >
          {headerBadgeText}
        </span>
      </div>

      <div className="p-6">
        {safeActiveView === 'menu' && (
          <div>
            <h3 className="text-lg font-bold text-gray-800 mb-4 border-l-4 border-red-600 pl-3">
              Pilih Menu Pengelolaan
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {allowedCards.map((card) => (
                <button
                  key={card.id}
                  type="button"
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

        {safeActiveView === 'kegiatan' && (
          <AdminMakrab
            isAdmin={isAdmin}
            userRoles={userRoles}
            onBack={() => setActiveView('menu')}
            showAlert={showAlert}
            showConfirm={showConfirm}
          />
        )}

        {(safeActiveView === 'tugas' ||
          safeActiveView === 'kas' ||
          safeActiveView === 'pengurus') && (
          <AdminFiturKelas
            key={safeActiveView}
            initialView={safeActiveView}
            onBack={() => setActiveView('menu')}
            showAlert={showAlert}
            showConfirm={showConfirm}
          />
        )}

        {(safeActiveView === 'matkul' || safeActiveView === 'jadwal') && (
          <AdminAkademik
            key={safeActiveView}
            initialView={safeActiveView}
            onBack={() => setActiveView('menu')}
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
            onBack={() => setActiveView('menu')}
            showAlert={showAlert}
            showConfirm={showConfirm}
          />
        )}

        {safeActiveView === 'roles' && isAdmin && (
          <RoleDelegationManager
            onBack={() => setActiveView('menu')}
            showAlert={showAlert}
            showConfirm={showConfirm}
          />
        )}
      </div>
    </div>
  );
}