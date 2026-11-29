import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { ArrowLeft, Plus } from 'lucide-react';

export default function AdminMahasiswa({ initialView, onBack, showAlert, showConfirm }) {
  const [mahasiswaList, setMahasiswaList] = useState([]);

  // State Tambah Mahasiswa
  const [nimBaru, setNimBaru] = useState('');
  const [namaBaru, setNamaBaru] = useState('');
  const [hpBaru, setHpBaru] = useState('');

  // State Modal Edit Mahasiswa
  const [editItem, setEditItem] = useState(null);

  // State Pengaturan Semester Aktif
  const [daftarSemester, setDaftarSemester] = useState([1, 2, 3]);
  const [semesterAktif, setSemesterAktif] = useState(3);

  const fetchData = async () => {
    const [{ data: mhsData }, { data: setData }] = await Promise.all([
      supabase.from('mahasiswa').select('*').order('no', { ascending: true }),
      supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
    ]);

    if (mhsData) setMahasiswaList(mhsData);
    if (setData?.data) {
      setDaftarSemester(setData.data.list || [1, 2, 3]);
      setSemesterAktif(setData.data.aktif || 3);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  // --- CRUD MASTER MAHASISWA ---
  const handleTambahMahasiswa = async (e) => {
    e.preventDefault();
    if (!nimBaru.trim() || !namaBaru.trim()) {
      return showAlert('NIM dan Nama tidak boleh kosong!', 'error');
    }

    const maxNo = mahasiswaList.reduce((max, m) => Math.max(max, Number(m.no) || 0), 0);
    const { error } = await supabase.from('mahasiswa').insert([
      {
        no: maxNo + 1,
        nim: nimBaru.trim(),
        nama: namaBaru.trim().toUpperCase(),
        noHp: hpBaru.trim() || '-',
      },
    ]);

    if (error) return showAlert('Gagal menambah mahasiswa: ' + error.message, 'error');
    setNimBaru('');
    setNamaBaru('');
    setHpBaru('');
    fetchData();
    showAlert('Mahasiswa baru berhasil ditambahkan!', 'sukses');
  };

  const handleSimpanEdit = async (e) => {
    e.preventDefault();
    if (!editItem?.nim?.trim() || !editItem?.nama?.trim()) {
      return showAlert('NIM dan Nama tidak boleh kosong!', 'error');
    }

    const { error } = await supabase
      .from('mahasiswa')
      .update({
        nim: editItem.nim.trim(),
        nama: editItem.nama.trim().toUpperCase(),
        noHp: editItem.noHp?.trim() || '-',
      })
      .eq('id', editItem.id);

    if (error) return showAlert('Gagal memperbarui data: ' + error.message, 'error');
    setEditItem(null);
    fetchData();
    showAlert('Data mahasiswa berhasil diperbarui!', 'sukses');
  };

  const handleHapusMahasiswa = (id, nama) => {
    showConfirm(`Yakin ingin menghapus ${nama} dari Master Data?`, async () => {
      await supabase.from('mahasiswa').delete().eq('id', id);
      fetchData();
    });
  };

  // --- MANAJEMEN AKUN LOGIN ---
  const handleResetPassword = (email) => {
    showConfirm(`Kirim link reset password ke email: ${email}?`, async () => {
      const { error } = await supabase.auth.resetPasswordForEmail(email);
      if (error) return showAlert('Gagal mengirim link: ' + error.message, 'error');
      showAlert('Terkirim! Link pemulihan telah dikirim ke ' + email, 'sukses');
    });
  };

  const handleUnlinkAkun = (id, nama, username) => {
    showConfirm(
      `PERINGATAN!\n\nYakin ingin MENGHAPUS tautan akun (@${username}) milik ${nama}?\n\nJika dihapus, mahasiswa tersebut harus mendaftar ulang agar bisa masuk kembali.`,
      async () => {
        const { error } = await supabase
          .from('mahasiswa')
          .update({
            userId: null,
            username: null,
            email: null,
          })
          .eq('id', id);

        if (error) return showAlert('Gagal memutus tautan akun: ' + error.message, 'error');
        fetchData();
        showAlert(`Tautan akun milik ${nama} berhasil diputuskan.`, 'sukses');
      }
    );
  };

  // --- PENGATURAN SEMESTER AKTIF ---
  const handleSimpanPengaturan = async () => {
    const { error } = await supabase.from('pengaturan').upsert({
      id: 'semester_jadwal',
      data: { list: daftarSemester, aktif: Number(semesterAktif) },
    });

    if (error) return showAlert('Gagal menyimpan pengaturan: ' + error.message, 'error');
    showAlert(`Semester ${semesterAktif} ditetapkan sebagai semester berjalan!`, 'sukses');
  };

  // VIEW: KELOLA AKUN LOGIN
  if (initialView === 'akun') {
    return (
      <div className="animate-fade-in">
        <button
          onClick={onBack}
          className="mb-5 text-sm text-red-700 font-bold hover:underline flex items-center gap-1.5 bg-red-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Menu Utama</span>
        </button>

        <h3 className="font-bold text-gray-800 mb-2 border-l-4 border-teal-500 pl-3 text-xl">
          Manajemen Akun Login Mahasiswa
        </h3>
        <p className="text-sm text-gray-500 mb-4">
          Pantau mahasiswa yang sudah menautkan akun. Gunakan tombol <b>Unlink</b> jika mahasiswa
          salah daftar dan perlu mendaftar ulang dari awal, atau <b>Reset PW</b> untuk mengirim link
          pemulihan ke email mereka.
        </p>

        <div className="overflow-x-auto border rounded-xl border-gray-200">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                  Nama Lengkap
                </th>
                <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                  Username & Email
                </th>
                <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                  Status Akun
                </th>
                <th className="px-4 py-3 text-right text-xs font-bold text-gray-700 uppercase">
                  Aksi
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {mahasiswaList.map((item) => {
                const hasAccount = Boolean(item.username && item.email);
                return (
                  <tr key={item.id} className="hover:bg-blue-50 transition">
                    <td className="px-4 py-3 whitespace-nowrap text-sm font-medium text-gray-900">
                      {item.nama}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {hasAccount ? (
                        <div>
                          <div className="text-sm font-bold text-blue-700">@{item.username}</div>
                          <div className="text-xs text-gray-500">{item.email}</div>
                        </div>
                      ) : (
                        <span className="text-xs text-gray-400 italic">Belum ada data</span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {hasAccount ? (
                        <span className="bg-teal-100 text-teal-800 text-xs px-2.5 py-1 rounded-lg font-bold">
                          Terdaftar
                        </span>
                      ) : (
                        <span className="bg-gray-100 text-gray-500 text-xs px-2.5 py-1 rounded-lg font-bold">
                          Belum Daftar
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right space-x-1">
                      {hasAccount ? (
                        <>
                          <button
                            onClick={() => handleResetPassword(item.email)}
                            className="text-xs bg-blue-100 text-blue-700 px-3 py-1.5 rounded-lg font-bold hover:bg-blue-200 transition cursor-pointer"
                          >
                            Reset PW
                          </button>
                          <button
                            onClick={() => handleUnlinkAkun(item.id, item.nama, item.username)}
                            className="text-xs bg-red-100 text-red-700 px-3 py-1.5 rounded-lg font-bold hover:bg-red-200 transition cursor-pointer"
                          >
                            Unlink
                          </button>
                        </>
                      ) : (
                        <span className="text-xs text-gray-300">-</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // VIEW: PENGATURAN KELAS
  if (initialView === 'settings') {
    return (
      <div className="animate-fade-in">
        <button
          onClick={onBack}
          className="mb-5 text-sm text-red-700 font-bold hover:underline flex items-center gap-1.5 bg-red-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Menu Admin</span>
        </button>

        <div className="max-w-lg bg-gray-50 p-6 rounded-2xl border border-gray-200 space-y-4">
          <h3 className="font-bold text-lg text-gray-800 border-l-4 border-gray-700 pl-3">
            Pengaturan Semester Berjalan
          </h3>
          <p className="text-xs text-gray-500">
            Menentukan semester default yang ditampilkan di halaman Beranda dan Jadwal Kuliah.
          </p>
          <div>
            <label className="block text-xs font-bold text-gray-700 mb-1">
              Pilih Semester Aktif
            </label>
            <select
              value={semesterAktif}
              onChange={(e) => setSemesterAktif(e.target.value)}
              className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold"
            >
              {daftarSemester.map((smt) => (
                <option key={smt} value={smt}>
                  Semester {smt}
                </option>
              ))}
            </select>
          </div>
          <button
            onClick={handleSimpanPengaturan}
            className="bg-blue-800 hover:bg-blue-900 text-white text-sm font-bold px-5 py-2 rounded-xl transition cursor-pointer"
          >
            Simpan Pengaturan
          </button>
        </div>
      </div>
    );
  }

  // VIEW: DATA MAHASISWA
  return (
    <div className="animate-fade-in">
      <button
        onClick={onBack}
        className="mb-5 text-sm text-red-700 font-bold hover:underline flex items-center gap-1.5 bg-red-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Kembali ke Menu Admin</span>
      </button>

      <form
        onSubmit={handleTambahMahasiswa}
        className="mb-6 bg-gray-50 p-4 rounded-xl border border-gray-200 flex flex-col sm:flex-row gap-3 items-end"
      >
        <div className="flex-1 w-full grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-bold text-gray-700 mb-1">NIM</label>
            <input
              type="text"
              value={nimBaru}
              onChange={(e) => setNimBaru(e.target.value)}
              className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              placeholder="Contoh: 251011701..."
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-gray-700 mb-1">Nama Lengkap</label>
            <input
              type="text"
              value={namaBaru}
              onChange={(e) => setNamaBaru(e.target.value)}
              className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm uppercase"
              placeholder="Nama mahasiswa..."
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-gray-700 mb-1">No. WhatsApp</label>
            <input
              type="text"
              value={hpBaru}
              onChange={(e) => setHpBaru(e.target.value)}
              className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              placeholder="Contoh: 0812..."
            />
          </div>
        </div>
        <button
          type="submit"
          className="bg-blue-700 hover:bg-blue-800 text-white font-bold px-4 py-2 rounded-xl transition w-full sm:w-auto shadow-sm h-[38px] text-sm inline-flex items-center justify-center gap-1 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Tambah</span>
        </button>
      </form>

      <h3 className="font-bold text-gray-800 mb-3 border-l-4 border-blue-500 pl-2">
        Master Data Mahasiswa SIFP013
      </h3>
      <div className="overflow-x-auto border rounded-xl border-gray-200">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase w-14">No</th>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">NIM</th>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">Nama Lengkap</th>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">No. HP</th>
              <th className="px-4 py-3 text-right text-xs font-bold text-gray-700 uppercase">Aksi</th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {mahasiswaList.map((item) => (
              <tr key={item.id} className="hover:bg-blue-50 transition">
                <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-500">{item.no}</td>
                <td className="px-4 py-3 whitespace-nowrap text-sm font-medium text-gray-700">
                  {item.nim}
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-sm font-bold text-gray-900">
                  {item.nama}
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-500">
                  {item.noHp || '-'}
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-right space-x-1">
                  <button
                    onClick={() => setEditItem({ ...item })}
                    className="text-xs bg-yellow-100 text-yellow-800 font-bold px-3 py-1.5 rounded-lg hover:bg-yellow-200 transition cursor-pointer"
                  >
                    Edit
                  </button>
                  <button
                    onClick={() => handleHapusMahasiswa(item.id, item.nama)}
                    className="text-xs bg-red-100 text-red-700 font-bold px-3 py-1.5 rounded-lg hover:bg-red-600 hover:text-white transition cursor-pointer"
                  >
                    Hapus
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Modal Edit Mahasiswa */}
      {editItem && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center backdrop-blur-sm p-4 animate-fade-in">
          <form
            onSubmit={handleSimpanEdit}
            className="bg-white rounded-2xl shadow-2xl p-6 max-w-md w-full border border-gray-100 text-left"
          >
            <h3 className="text-lg font-bold text-gray-900 border-l-4 border-yellow-500 pl-2 mb-5">
              Edit Data Mahasiswa
            </h3>
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">NIM Mahasiswa</label>
                <input
                  type="text"
                  value={editItem.nim || ''}
                  onChange={(e) => setEditItem({ ...editItem, nim: e.target.value })}
                  className="w-full px-3.5 py-2 bg-gray-50 border border-gray-300 rounded-xl text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Nama Lengkap</label>
                <input
                  type="text"
                  value={editItem.nama || ''}
                  onChange={(e) => setEditItem({ ...editItem, nama: e.target.value })}
                  className="w-full px-3.5 py-2 bg-gray-50 border border-gray-300 rounded-xl text-sm uppercase"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">No. WhatsApp</label>
                <input
                  type="text"
                  value={editItem.noHp || ''}
                  onChange={(e) => setEditItem({ ...editItem, noHp: e.target.value })}
                  className="w-full px-3.5 py-2 bg-gray-50 border border-gray-300 rounded-xl text-sm"
                />
              </div>
            </div>
            <div className="flex gap-3 mt-7">
              <button
                type="button"
                onClick={() => setEditItem(null)}
                className="w-full py-2.5 px-4 rounded-xl bg-gray-100 border border-gray-200 text-sm font-bold text-gray-700 hover:bg-gray-200 transition cursor-pointer"
              >
                Batal
              </button>
              <button
                type="submit"
                className="w-full py-2.5 px-4 rounded-xl bg-yellow-500 text-sm font-bold text-white hover:bg-yellow-600 transition shadow-md cursor-pointer"
              >
                Simpan Perubahan
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}