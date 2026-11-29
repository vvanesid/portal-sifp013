import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import {
  ArrowLeft,
  Tent,
  Wallet,
  FileText,
  UserPlus,
  Download,
  Trash2,
  Plus,
} from 'lucide-react';

const STATUS_OPTIONS = ['On Progress', 'Coming Soon', 'Selesai', 'Cancelled'];

function normalizeStatus(status) {
  if (status === 'Sedang Aktif') return 'On Progress';
  if (status === 'Akan Datang') return 'Coming Soon';
  if (status === 'Dibatalkan') return 'Cancelled';
  return status || 'On Progress';
}

function getStatusBadgeClass(status) {
  const normalized = normalizeStatus(status);
  switch (normalized) {
    case 'On Progress':
      return 'bg-blue-100 text-blue-800 border-blue-200';
    case 'Coming Soon':
      return 'bg-yellow-100 text-yellow-800 border-yellow-200';
    case 'Selesai':
      return 'bg-emerald-100 text-emerald-800 border-emerald-200';
    case 'Cancelled':
      return 'bg-red-100 text-red-700 border-red-200';
    default:
      return 'bg-gray-100 text-gray-700 border-gray-200';
  }
}

export default function AdminMakrab({ onBack, showAlert, showConfirm }) {
  const [subView, setSubView] = useState('kegiatan-list'); // 'kegiatan-list' | 'makrab-menu' | 'makrab-pembayaran' | 'makrab-info'

  // State Kegiatan Lainnya
  const [kegiatanList, setKegiatanList] = useState([]);
  const [kegNama, setKegNama] = useState('');
  const [kegIkon, setKegIkon] = useState('');
  const [kegStatus, setKegStatus] = useState('On Progress');
  const [kegDesk, setKegDesk] = useState('');

  // State Pembayaran Makrab
  const [makrabList, setMakrabList] = useState([]);
  const [mahasiswaList, setMahasiswaList] = useState([]);
  const [pesertaManual, setPesertaManual] = useState('');

  // State Info, Konsumsi & Koordinator
  const [infoWaktu, setInfoWaktu] = useState('');
  const [infoLokasi, setInfoLokasi] = useState('');
  const [makrabStatus, setMakrabStatus] = useState('On Progress');
  const [konsumsiList, setKonsumsiList] = useState([]);
  const [menuNama, setMenuNama] = useState('');
  const [koordinatorList, setKoordinatorList] = useState([]);
  const [koordPosisi, setKoordPosisi] = useState('');
  const [koordNama, setKoordNama] = useState('');

  const fetchData = async () => {
    const [kegRes, makrabRes, mhsRes, infoRes, konsRes, koordRes] = await Promise.all([
      supabase.from('kegiatan').select('*').order('created_at', { ascending: false }),
      supabase.from('makrab').select('*').order('nama', { ascending: true }),
      supabase.from('mahasiswa').select('nama').order('no', { ascending: true }),
      supabase.from('pengaturan').select('data').eq('id', 'makrab_info').maybeSingle(),
      supabase.from('konsumsi_makrab').select('*').order('created_at', { ascending: true }),
      supabase.from('koordinator_makrab').select('*'),
    ]);

    if (kegRes.data) setKegiatanList(kegRes.data);
    if (makrabRes.data) setMakrabList(makrabRes.data);
    if (mhsRes.data) setMahasiswaList(mhsRes.data);
    if (infoRes.data?.data) {
      setInfoWaktu(infoRes.data.data.waktu || '');
      setInfoLokasi(infoRes.data.data.lokasi || '');
      setMakrabStatus(normalizeStatus(infoRes.data.data.status));
    }
    if (konsRes.data) setKonsumsiList(konsRes.data);
    if (koordRes.data) setKoordinatorList(koordRes.data);
  };

  useEffect(() => {
    fetchData();
  }, []);

  // --- CRUD KEGIATAN KELAS ---
  const handleTambahKegiatan = async (e) => {
    e.preventDefault();
    if (!kegNama.trim() || !kegDesk.trim()) {
      return showAlert('Nama dan Deskripsi Kegiatan wajib diisi!', 'error');
    }

    const { error } = await supabase.from('kegiatan').insert([
      {
        nama: kegNama.trim(),
        ikon: kegIkon.trim() || '📌',
        deskripsi: kegDesk.trim(),
        status: kegStatus,
      },
    ]);

    if (error) return showAlert('Gagal menyimpan: ' + error.message, 'error');
    setKegNama('');
    setKegIkon('');
    setKegDesk('');
    setKegStatus('On Progress');
    fetchData();
    showAlert('Kegiatan baru berhasil ditambahkan!', 'sukses');
  };

  const handleUbahStatusKegiatan = async (id, statusBaru) => {
    const { error } = await supabase
      .from('kegiatan')
      .update({ status: statusBaru })
      .eq('id', id);

    if (error) return showAlert('Gagal mengubah status: ' + error.message, 'error');
    fetchData();
    showAlert(`Status kegiatan diubah menjadi "${statusBaru}"!`, 'sukses');
  };

  const handleUbahStatusMakrab = async (statusBaru) => {
    setMakrabStatus(statusBaru);
    const { error } = await supabase.from('pengaturan').upsert({
      id: 'makrab_info',
      data: {
        waktu: infoWaktu.trim() || 'Sabtu - Minggu, (Jadwal Menyesuaikan)',
        lokasi: infoLokasi.trim() || 'Kawasan Wisata / Vila',
        status: statusBaru,
      },
    });

    if (error) return showAlert('Gagal mengubah status Makrab: ' + error.message, 'error');
    showAlert(`Status Malam Keakraban diubah menjadi "${statusBaru}"!`, 'sukses');
  };

  const handleHapusKegiatan = (id, nama) => {
    showConfirm(`Yakin ingin menghapus kegiatan "${nama}"?`, async () => {
      await supabase.from('kegiatan').delete().eq('id', id);
      fetchData();
    });
  };

  // --- CRUD PEMBAYARAN MAKRAB ---
  const handleTambahPesertaManual = async (e) => {
    e.preventDefault();
    const namaUpper = pesertaManual.trim().toUpperCase();
    if (!namaUpper) return showAlert('Nama peserta tidak boleh kosong!', 'error');

    const { error } = await supabase.from('makrab').insert([{ nama: namaUpper, status: '-' }]);
    if (error) return showAlert('Gagal menambah peserta: ' + error.message, 'error');

    setPesertaManual('');
    fetchData();
    showAlert('Peserta berhasil ditambahkan ke daftar Makrab!', 'sukses');
  };

  const handleImporSemuaMahasiswa = () => {
    if (mahasiswaList.length === 0) {
      return showAlert('Master Data Mahasiswa masih kosong.', 'error');
    }

    showConfirm(
      `Yakin ingin mengimpor ${mahasiswaList.length} mahasiswa SIFP013 ke dalam daftar Makrab?`,
      async () => {
        const existingNames = new Set(makrabList.map((m) => m.nama.trim().toLowerCase()));
        const toInsert = mahasiswaList
          .filter((m) => !existingNames.has(m.nama.trim().toLowerCase()))
          .map((m) => ({ nama: m.nama.trim().toUpperCase(), status: '-' }));

        if (toInsert.length === 0) {
          return showAlert('Semua mahasiswa SIFP013 sudah ada di daftar Makrab.', 'info');
        }

        const { error } = await supabase.from('makrab').insert(toInsert);
        if (error) return showAlert('Gagal mengimpor: ' + error.message, 'error');

        fetchData();
        showAlert(
          `Impor selesai!\n- Berhasil ditambahkan: ${toInsert.length} mahasiswa\n- Dilewati (sudah ada): ${mahasiswaList.length - toInsert.length} mahasiswa`,
          'sukses'
        );
      }
    );
  };

  const handleUbahStatusBayarMakrab = async (id, statusBaru) => {
    const { error } = await supabase.from('makrab').update({ status: statusBaru }).eq('id', id);
    if (error) return showAlert('Gagal memperbarui status: ' + error.message, 'error');
    fetchData();
  };

  const handleHapusPesertaMakrab = (id, nama) => {
    showConfirm(`Yakin ingin menghapus ${nama} dari daftar Makrab?`, async () => {
      await supabase.from('makrab').delete().eq('id', id);
      fetchData();
    });
  };

  // --- CRUD INFO, KONSUMSI & KOORDINATOR ---
  const handleSimpanLokasiWaktu = async () => {
    const { error } = await supabase.from('pengaturan').upsert({
      id: 'makrab_info',
      data: {
        waktu: infoWaktu.trim() || 'Sabtu - Minggu, (Jadwal Menyesuaikan)',
        lokasi: infoLokasi.trim() || 'Kawasan Wisata / Vila',
        status: makrabStatus,
      },
    });

    if (error) return showAlert('Gagal menyimpan: ' + error.message, 'error');
    showAlert('Waktu dan lokasi berhasil diperbarui!', 'sukses');
  };

  const handleTambahMenu = async (e) => {
    e.preventDefault();
    if (!menuNama.trim()) return showAlert('Nama menu tidak boleh kosong!', 'error');

    const { error } = await supabase.from('konsumsi_makrab').insert([
      { namaMenu: menuNama.trim(), divisi: 'Panitia Konsumsi' },
    ]);
    if (error) return showAlert('Gagal: ' + error.message, 'error');

    setMenuNama('');
    fetchData();
  };

  const handleHapusMenu = (id) => {
    showConfirm('Yakin ingin menghapus menu konsumsi ini?', async () => {
      await supabase.from('konsumsi_makrab').delete().eq('id', id);
      fetchData();
    });
  };

  const handleTambahKoordinator = async (e) => {
    e.preventDefault();
    if (!koordPosisi.trim() || !koordNama.trim()) {
      return showAlert('Posisi dan Nama tidak boleh kosong!', 'error');
    }

    const { error } = await supabase.from('koordinator_makrab').insert([
      { posisi: koordPosisi.trim(), nama: koordNama.trim() },
    ]);
    if (error) return showAlert('Gagal: ' + error.message, 'error');

    setKoordPosisi('');
    setKoordNama('');
    fetchData();
  };

  const handleHapusKoordinator = (id) => {
    showConfirm('Yakin ingin menghapus panitia ini?', async () => {
      await supabase.from('koordinator_makrab').delete().eq('id', id);
      fetchData();
    });
  };

  // VIEW 2.1: KELOLA PEMBAYARAN MAKRAB
  if (subView === 'makrab-pembayaran') {
    return (
      <div className="animate-fade-in">
        <button
          onClick={() => setSubView('makrab-menu')}
          className="mb-5 text-sm text-red-700 font-bold hover:underline flex items-center gap-1.5 bg-red-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Menu Makrab</span>
        </button>

        <div className="mb-6 bg-gray-50 p-4 rounded-xl border border-gray-200 flex flex-col gap-3">
          <form onSubmit={handleTambahPesertaManual} className="flex flex-col sm:flex-row gap-3 items-end">
            <div className="flex-1 w-full">
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Tambah Peserta Manual (Mahasiswa Luar / Tambahan)
              </label>
              <input
                type="text"
                value={pesertaManual}
                onChange={(e) => setPesertaManual(e.target.value)}
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-green-500 text-sm uppercase"
                placeholder="Masukkan nama lengkap peserta..."
              />
            </div>
            <button
              type="submit"
              className="bg-green-700 hover:bg-green-800 text-white font-bold px-4 py-2 rounded-xl transition w-full sm:w-auto shadow-sm text-sm h-[38px] whitespace-nowrap flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <UserPlus className="w-4 h-4" />
              <span>Tambah Manual</span>
            </button>
          </form>

          <div className="pt-3 border-t border-gray-200 flex justify-between items-center flex-wrap gap-2">
            <p className="text-xs text-gray-500">
              Atau tarik seluruh daftar nama resmi mahasiswa SIFP013 sekaligus:
            </p>
            <button
              type="button"
              onClick={handleImporSemuaMahasiswa}
              className="bg-blue-700 hover:bg-blue-800 text-white font-bold px-4 py-2 rounded-xl transition shadow-sm text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Impor Semua Mahasiswa SIFP013</span>
            </button>
          </div>
        </div>

        <h3 className="font-bold text-gray-800 mb-3">Data Pembayaran Peserta Makrab</h3>
        <div className="overflow-x-auto border rounded-xl border-gray-200">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase w-14">No</th>
                <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">Nama Peserta</th>
                <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">Status</th>
                <th className="px-4 py-3 text-right text-xs font-bold text-gray-700 uppercase">Aksi Control Panel</th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {makrabList.length === 0 ? (
                <tr>
                  <td colSpan="4" className="px-6 py-8 text-center text-sm text-gray-400">
                    Belum ada peserta makrab. Klik tombol Impor di atas untuk mengisi otomatis.
                  </td>
                </tr>
              ) : (
                makrabList.map((item, idx) => (
                  <tr key={item.id} className="hover:bg-gray-50 transition">
                    <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-500">{idx + 1}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-sm font-medium text-gray-900">
                      {item.nama}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {item.status === 'LUNAS' ? (
                        <span className="px-2.5 py-0.5 text-xs font-bold rounded-full bg-green-100 text-green-800">
                          LUNAS
                        </span>
                      ) : item.status === 'DP 50%' ? (
                        <span className="px-2.5 py-0.5 text-xs font-bold rounded-full bg-yellow-100 text-yellow-800">
                          DP 50%
                        </span>
                      ) : (
                        <span className="text-gray-400 text-sm">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right space-x-1">
                      {item.status !== 'DP 50%' && item.status !== 'LUNAS' && (
                        <button
                          onClick={() => handleUbahStatusBayarMakrab(item.id, 'DP 50%')}
                          className="text-xs bg-yellow-100 text-yellow-800 font-bold px-2.5 py-1.5 rounded-lg hover:bg-yellow-200 transition cursor-pointer"
                        >
                          DP 50%
                        </button>
                      )}
                      {item.status !== 'LUNAS' && (
                        <button
                          onClick={() => handleUbahStatusBayarMakrab(item.id, 'LUNAS')}
                          className="text-xs bg-blue-100 text-blue-800 font-bold px-2.5 py-1.5 rounded-lg hover:bg-blue-200 transition cursor-pointer"
                        >
                          {item.status === 'DP 50%' ? 'Pelunasan' : 'LUNAS'}
                        </button>
                      )}
                      {(item.status === 'LUNAS' || item.status === 'DP 50%') && (
                        <button
                          onClick={() => handleUbahStatusBayarMakrab(item.id, '-')}
                          className="text-xs bg-red-100 text-red-700 font-bold px-2.5 py-1.5 rounded-lg hover:bg-red-200 transition cursor-pointer"
                        >
                          Batalkan
                        </button>
                      )}
                      <button
                        onClick={() => handleHapusPesertaMakrab(item.id, item.nama)}
                        className="text-xs bg-gray-200 text-gray-700 font-bold px-2.5 py-1.5 rounded-lg hover:bg-red-600 hover:text-white transition cursor-pointer"
                      >
                        Hapus
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // VIEW 2.2: KELOLA INFO, KONSUMSI & PANITIA
  if (subView === 'makrab-info') {
    return (
      <div className="animate-fade-in">
        <button
          onClick={() => setSubView('makrab-menu')}
          className="mb-5 text-sm text-red-700 font-bold hover:underline flex items-center gap-1.5 bg-red-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Menu Makrab</span>
        </button>

        <div className="space-y-6">
          <h3 className="font-bold text-xl text-gray-800 border-l-4 border-yellow-500 pl-3">
            Pengaturan Informasi & Panitia Makrab
          </h3>

          {/* Lokasi & Waktu */}
          <div className="p-4 bg-gray-50 rounded-xl border border-gray-200 space-y-3">
            <h4 className="font-bold text-sm text-gray-700">📍 Lokasi & Waktu Pelaksanaan</h4>
            <input
              type="text"
              value={infoWaktu}
              onChange={(e) => setInfoWaktu(e.target.value)}
              className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              placeholder="Waktu kegiatan..."
            />
            <input
              type="text"
              value={infoLokasi}
              onChange={(e) => setInfoLokasi(e.target.value)}
              className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              placeholder="Lokasi kegiatan..."
            />
            <button
              onClick={handleSimpanLokasiWaktu}
              className="bg-yellow-600 hover:bg-yellow-700 text-white text-xs font-bold px-4 py-2 rounded-xl transition cursor-pointer"
            >
              Simpan Perubahan Lokasi/Waktu
            </button>
          </div>

          {/* Menu Konsumsi */}
          <div className="p-4 bg-gray-50 rounded-xl border border-gray-200 space-y-3">
            <h4 className="font-bold text-sm text-gray-700">🍔 Kelola Menu Konsumsi</h4>
            <form onSubmit={handleTambahMenu} className="flex gap-2">
              <input
                type="text"
                value={menuNama}
                onChange={(e) => setMenuNama(e.target.value)}
                className="flex-1 px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                placeholder="Nama Menu (mis: Sate Ayam & Lontong)"
              />
              <button
                type="submit"
                className="bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold px-4 py-2 rounded-xl transition cursor-pointer"
              >
                + Tambah Menu
              </button>
            </form>
            <div className="space-y-2 pt-1">
              {konsumsiList.map((item) => (
                <div
                  key={item.id}
                  className="flex justify-between items-center p-2.5 bg-white rounded-xl border border-gray-200 text-sm"
                >
                  <span>{item.namaMenu}</span>
                  <button
                    onClick={() => handleHapusMenu(item.id)}
                    className="text-xs bg-red-100 text-red-700 px-2.5 py-1 rounded-lg font-bold hover:bg-red-200 cursor-pointer"
                  >
                    Hapus
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Koordinator & Panitia */}
          <div className="p-4 bg-gray-50 rounded-xl border border-gray-200 space-y-3">
            <h4 className="font-bold text-sm text-gray-700">👥 Kelola Koordinator & Panitia</h4>
            <form onSubmit={handleTambahKoordinator} className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={koordPosisi}
                  onChange={(e) => setKoordPosisi(e.target.value)}
                  className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                  placeholder="Posisi (mis: Ketua Pelaksana)"
                />
                <input
                  type="text"
                  value={koordNama}
                  onChange={(e) => setKoordNama(e.target.value)}
                  className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                  placeholder="Nama Mahasiswa"
                />
              </div>
              <button
                type="submit"
                className="bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold px-4 py-2 rounded-xl transition cursor-pointer"
              >
                + Tambah Panitia
              </button>
            </form>
            <div className="space-y-2 pt-1">
              {koordinatorList.map((item) => (
                <div
                  key={item.id}
                  className="flex justify-between items-center p-2.5 bg-white rounded-xl border border-gray-200 text-sm"
                >
                  <span>
                    <b>{item.posisi}:</b> {item.nama}
                  </span>
                  <button
                    onClick={() => handleHapusKoordinator(item.id)}
                    className="text-xs bg-red-100 text-red-700 px-2.5 py-1 rounded-lg font-bold hover:bg-red-200 cursor-pointer"
                  >
                    Hapus
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // VIEW 2: DASHBOARD MENU MAKRAB
  if (subView === 'makrab-menu') {
    return (
      <div className="animate-fade-in">
        <button
          onClick={() => setSubView('kegiatan-list')}
          className="mb-5 text-sm text-red-700 font-bold hover:underline flex items-center gap-1.5 bg-red-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Daftar Kegiatan</span>
        </button>

        <div className="bg-red-800 rounded-2xl p-6 text-white mb-6 shadow-md">
          <h2 className="text-2xl font-bold">Panel Pengelolaan Makrab</h2>
          <p className="text-red-200 text-sm mt-1">
            Pilih bagian yang ingin Anda perbarui atau kelola.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <button
            onClick={() => setSubView('makrab-pembayaran')}
            className="p-5 bg-white border border-gray-200 rounded-2xl shadow-sm hover:shadow-md hover:border-blue-500 text-left transition group cursor-pointer"
          >
            <Wallet className="w-8 h-8 text-blue-600 mb-3 group-hover:scale-110 transition" />
            <h4 className="font-bold text-gray-800 text-lg">Kelola Pembayaran</h4>
            <p className="text-xs text-gray-500 mt-1">
              Set status lunas, DP 50%, atau impor peserta kelas
            </p>
          </button>

          <button
            onClick={() => setSubView('makrab-info')}
            className="p-5 bg-white border border-gray-200 rounded-2xl shadow-sm hover:shadow-md hover:border-yellow-500 text-left transition group cursor-pointer"
          >
            <FileText className="w-8 h-8 text-yellow-600 mb-3 group-hover:scale-110 transition" />
            <h4 className="font-bold text-gray-800 text-lg">Info, Konsumsi & Panitia</h4>
            <p className="text-xs text-gray-500 mt-1">
              Ubah waktu, lokasi, menu konsumsi, & daftar panitia
            </p>
          </button>
        </div>
      </div>
    );
  }

  // VIEW 1: DAFTAR KEGIATAN (ADMIN)
  return (
    <div className="animate-fade-in">
      <button
        onClick={onBack}
        className="mb-5 text-sm text-red-700 font-bold hover:underline flex items-center gap-1.5 bg-red-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Kembali ke Menu Utama</span>
      </button>

      <form
        onSubmit={handleTambahKegiatan}
        className="mb-6 bg-gray-50 p-4 rounded-xl border border-gray-200"
      >
        <h4 className="font-bold text-gray-700 mb-3 text-sm">Tambah Kegiatan Kelas Baru</h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
          <input
            type="text"
            value={kegNama}
            onChange={(e) => setKegNama(e.target.value)}
            className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm lg:col-span-2"
            placeholder="Nama Kegiatan (mis: Buka Puasa Bersama)"
          />
          <input
            type="text"
            value={kegIkon}
            onChange={(e) => setKegIkon(e.target.value)}
            className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
            placeholder="Emoji Ikon (mis: 🍲)"
          />
          <select
            value={kegStatus}
            onChange={(e) => setKegStatus(e.target.value)}
            className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold"
          >
            {STATUS_OPTIONS.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={kegDesk}
            onChange={(e) => setKegDesk(e.target.value)}
            className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm sm:col-span-2 lg:col-span-4"
            placeholder="Deskripsi atau keterangan singkat acara..."
          />
        </div>
        <button
          type="submit"
          className="bg-green-600 hover:bg-green-700 text-white font-bold px-4 py-2 rounded-xl transition shadow-sm text-sm inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Tambah Kegiatan</span>
        </button>
      </form>

      <h3 className="font-bold text-gray-800 mb-4 border-l-4 border-green-500 pl-3">
        Daftar Agenda & Kegiatan (Ubah Status Live)
      </h3>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Card Event Utama Makrab */}
        <div className="bg-white p-5 border border-gray-200 rounded-2xl shadow-sm hover:border-blue-400 transition flex flex-col justify-between gap-4">
          <div
            onClick={() => setSubView('makrab-menu')}
            className="flex items-center justify-between cursor-pointer group"
          >
            <div className="flex items-center gap-4">
              <div className="p-3 bg-blue-50 text-blue-700 rounded-xl group-hover:scale-110 transition">
                <Tent className="w-7 h-7" />
              </div>
              <div>
                <h4 className="font-bold text-gray-800 text-base group-hover:text-blue-700 transition">
                  Malam Keakraban
                </h4>
                <p className="text-xs text-gray-500 mt-0.5">Klik untuk kelola pembayaran & panitia</p>
              </div>
            </div>
            <span className="text-xs font-bold text-white bg-blue-600 px-2.5 py-1 rounded-lg">
              Main Event
            </span>
          </div>

          <div className="pt-3 border-t border-gray-100 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-gray-500">Status Event:</span>
            <select
              value={makrabStatus}
              onChange={(e) => handleUbahStatusMakrab(e.target.value)}
              className={`text-xs font-bold px-3 py-1.5 rounded-lg border cursor-pointer focus:outline-none ${getStatusBadgeClass(
                makrabStatus
              )}`}
            >
              {STATUS_OPTIONS.map((st) => (
                <option key={st} value={st} className="bg-white text-gray-800">
                  {st}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Kegiatan Dinamis */}
        {kegiatanList.map((item) => {
          const normalizedStatus = normalizeStatus(item.status);

          return (
            <div
              key={item.id}
              className="bg-white p-5 border border-gray-200 rounded-2xl shadow-sm flex flex-col justify-between gap-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3.5">
                  <div className="text-3xl bg-gray-50 p-3 rounded-xl shrink-0">
                    {item.ikon || '📌'}
                  </div>
                  <div>
                    <h4
                      className={`font-bold text-gray-800 text-base ${
                        normalizedStatus === 'Cancelled' ? 'line-through text-gray-400' : ''
                      }`}
                    >
                      {item.nama}
                    </h4>
                    <p className="text-xs text-gray-500 mt-0.5 line-clamp-2">{item.deskripsi}</p>
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-gray-100 flex items-center justify-between gap-2">
                <select
                  value={normalizedStatus}
                  onChange={(e) => handleUbahStatusKegiatan(item.id, e.target.value)}
                  className={`text-xs font-bold px-3 py-1.5 rounded-lg border cursor-pointer focus:outline-none ${getStatusBadgeClass(
                    normalizedStatus
                  )}`}
                >
                  {STATUS_OPTIONS.map((st) => (
                    <option key={st} value={st} className="bg-white text-gray-800">
                      {st}
                    </option>
                  ))}
                </select>

                <button
                  onClick={() => handleHapusKegiatan(item.id, item.nama)}
                  className="text-xs bg-red-50 text-red-700 font-bold px-3 py-1.5 rounded-lg hover:bg-red-600 hover:text-white transition inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Hapus</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}