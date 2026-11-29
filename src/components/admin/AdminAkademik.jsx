import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { ArrowLeft, Plus, Trash2, ExternalLink } from 'lucide-react';

const URUTAN_HARI = { Senin: 1, Selasa: 2, Rabu: 3, Kamis: 4, Jumat: 5, Sabtu: 6 };

export default function AdminAkademik({ initialView, onBack, showAlert, showConfirm }) {
  const [view, setView] = useState(initialView); // 'matkul' | 'modul' | 'jadwal'
  const [daftarSemester, setDaftarSemester] = useState([1, 2, 3]);
  const [aktifSmt, setAktifSmt] = useState(3);

  // State Matkul & Modul
  const [matkulList, setMatkulList] = useState([]);
  const [matkulNama, setMatkulNama] = useState('');
  const [matkulSmt, setMatkulSmt] = useState(3);
  const [matkulDosen, setMatkulDosen] = useState('');
  const [selectedMatkulId, setSelectedMatkulId] = useState(null);

  const [modulKe, setModulKe] = useState(1);
  const [modulJudul, setModulJudul] = useState('');
  const [modulLink, setModulLink] = useState('');

  // State Jadwal Kuliah
  const [jadwalList, setJadwalList] = useState([]);
  const [smtBaru, setSmtBaru] = useState('');
  const [jadwalSmt, setJadwalSmt] = useState(3);
  const [jadwalHari, setJadwalHari] = useState('Senin');
  const [jadwalJam, setJadwalJam] = useState('');
  const [jadwalMatkul, setJadwalMatkul] = useState('');
  const [jadwalDosen, setJadwalDosen] = useState('');
  const [jadwalRuang, setJadwalRuang] = useState('');

  const fetchData = async () => {
    const [setRes, matkulRes, jadwalRes] = await Promise.all([
      supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
      supabase.from('matkul').select('*'),
      supabase.from('jadwal_kuliah').select('*'),
    ]);

    if (setRes.data?.data) {
      const list = setRes.data.data.list || [1, 2, 3];
      const aktif = setRes.data.data.aktif || 3;
      setDaftarSemester(list);
      setAktifSmt(aktif);
      setMatkulSmt(aktif);
      setJadwalSmt(aktif);
    }

    if (matkulRes.data) setMatkulList(matkulRes.data);
    if (jadwalRes.data) setJadwalList(jadwalRes.data);
  };

  useEffect(() => {
    fetchData();
  }, []);

  // --- CRUD MATKUL & MODUL ---
  const handleTambahMatkul = async (e) => {
    e.preventDefault();
    if (!matkulNama.trim()) return showAlert('Nama Mata Kuliah tidak boleh kosong!', 'error');

    const { error } = await supabase.from('matkul').insert([
      {
        nama: matkulNama.trim(),
        dosen: matkulDosen.trim() || 'Belum ditentukan',
        semester: Number(matkulSmt),
        modul: [],
      },
    ]);

    if (error) return showAlert('Gagal menambah matkul: ' + error.message, 'error');
    setMatkulNama('');
    setMatkulDosen('');
    fetchData();
  };

  const handleHapusMatkul = (id, nama) => {
    showConfirm(`Yakin menghapus matkul ${nama} dan seluruh modulnya secara permanen?`, async () => {
      await supabase.from('matkul').delete().eq('id', id);
      fetchData();
      showAlert('Mata kuliah berhasil dihapus!', 'sukses');
    });
  };

  const openModulManager = (matkulObj) => {
    setSelectedMatkulId(matkulObj.id);
    const moduls = matkulObj.modul || [];
    const maxKe = moduls.reduce((max, m) => Math.max(max, Number(m.ke) || 0), 0);
    setModulKe(maxKe + 1);
    setView('modul');
  };

  const selectedMatkul = matkulList.find((m) => m.id === selectedMatkulId);

  const handleTambahModul = async (e) => {
    e.preventDefault();
    if (!selectedMatkul || !modulKe || !modulJudul.trim()) {
      return showAlert('Pertemuan dan Judul tidak boleh kosong!', 'error');
    }

    const updatedModuls = [
      ...(selectedMatkul.modul || []),
      { ke: Number(modulKe), judul: modulJudul.trim(), link: modulLink.trim() },
    ];

    const { error } = await supabase
      .from('matkul')
      .update({ modul: updatedModuls })
      .eq('id', selectedMatkul.id);

    if (error) return showAlert('Gagal menyimpan: ' + error.message, 'error');
    setModulJudul('');
    setModulLink('');
    setModulKe(Number(modulKe) + 1);
    fetchData();
  };

  const handleHapusModul = (indexToRemove, pertKe) => {
    if (!selectedMatkul) return;
    showConfirm(`Yakin menghapus baris Pertemuan ${pertKe}?`, async () => {
      const sorted = [...(selectedMatkul.modul || [])].sort((a, b) => Number(a.ke) - Number(b.ke));
      sorted.splice(indexToRemove, 1);

      await supabase.from('matkul').update({ modul: sorted }).eq('id', selectedMatkul.id);
      fetchData();
    });
  };

  // --- CRUD JADWAL KULIAH ---
  const handleTambahSemester = async (e) => {
    e.preventDefault();
    const num = parseInt(smtBaru, 10);
    if (!num || daftarSemester.includes(num)) {
      return showAlert('Semester tidak valid atau sudah terdaftar!', 'error');
    }

    const newList = [...daftarSemester, num].sort((a, b) => a - b);
    const { error } = await supabase.from('pengaturan').upsert({
      id: 'semester_jadwal',
      data: { list: newList, aktif: num },
    });

    if (error) return showAlert('Gagal: ' + error.message, 'error');
    setSmtBaru('');
    fetchData();
    showAlert(`Semester ${num} berhasil ditambahkan dan dijadikan aktif!`, 'sukses');
  };

  const handleTambahJadwal = async (e) => {
    e.preventDefault();
    if (!jadwalJam.trim() || !jadwalMatkul.trim()) {
      return showAlert('Jam dan Mata Kuliah wajib diisi!', 'error');
    }

    const { error } = await supabase.from('jadwal_kuliah').insert([
      {
        semester: Number(jadwalSmt),
        hari: jadwalHari,
        jam: jadwalJam.trim(),
        matkul: jadwalMatkul.trim(),
        dosen: jadwalDosen.trim() || 'Belum ditentukan',
        ruang: jadwalRuang.trim() || '-',
      },
    ]);

    if (error) return showAlert('Gagal: ' + error.message, 'error');
    setJadwalJam('');
    setJadwalMatkul('');
    setJadwalDosen('');
    setJadwalRuang('');
    fetchData();
  };

  const handleHapusJadwal = (id) => {
    showConfirm('Yakin menghapus jadwal ini?', async () => {
      await supabase.from('jadwal_kuliah').delete().eq('id', id);
      fetchData();
    });
  };

  // VIEW: KELOLA MODUL MATKUL
  if (view === 'modul' && selectedMatkul) {
    const moduls = [...(selectedMatkul.modul || [])].sort((a, b) => Number(a.ke) - Number(b.ke));

    return (
      <div className="animate-fade-in">
        <button
          onClick={() => setView('matkul')}
          className="mb-5 text-sm text-red-700 font-bold hover:underline flex items-center gap-1.5 bg-red-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Daftar Matkul</span>
        </button>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
          <div className="p-4 border-b bg-gray-50">
            <h3 className="font-bold text-gray-800">Kelola Modul: {selectedMatkul.nama}</h3>
          </div>

          <form onSubmit={handleTambahModul} className="p-4 bg-gray-50 border-b border-gray-200">
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="number"
                value={modulKe}
                onChange={(e) => setModulKe(e.target.value)}
                className="w-full sm:w-24 px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                placeholder="Pert."
              />
              <input
                type="text"
                value={modulJudul}
                onChange={(e) => setModulJudul(e.target.value)}
                className="flex-1 px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                placeholder="Judul Materi / Topik..."
              />
              <input
                type="url"
                value={modulLink}
                onChange={(e) => setModulLink(e.target.value)}
                className="flex-1 px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                placeholder="Link Materi (G-Drive / Web)..."
              />
              <button
                type="submit"
                className="bg-blue-700 hover:bg-blue-800 text-white font-bold px-4 py-2 rounded-xl transition shadow-sm text-sm cursor-pointer"
              >
                + Simpan
              </button>
            </div>
          </form>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-white">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-bold text-gray-700 w-24">Pert.</th>
                  <th className="px-6 py-3 text-left text-xs font-bold text-gray-700">Materi Modul</th>
                  <th className="px-6 py-3 text-right text-xs font-bold text-gray-700 w-28">Aksi</th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {moduls.length === 0 ? (
                  <tr>
                    <td colSpan="3" className="px-6 py-8 text-center text-sm text-gray-500">
                      Belum ada modul ditambahkan.
                    </td>
                  </tr>
                ) : (
                  moduls.map((m, idx) => (
                    <tr key={idx} className="hover:bg-gray-50 transition">
                      <td className="px-6 py-4 whitespace-nowrap text-sm font-bold text-gray-700">
                        Pert. {m.ke}
                      </td>
                      <td className="px-6 py-4 text-sm text-gray-800">
                        <div>{m.judul}</div>
                        {m.link && (
                          <a
                            href={m.link}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs text-blue-600 hover:underline inline-flex items-center gap-1 mt-1"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Lihat Link</span>
                          </a>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-right">
                        <button
                          onClick={() => handleHapusModul(idx, m.ke)}
                          className="text-red-600 hover:text-red-900 font-bold text-xs bg-red-50 px-2.5 py-1.5 rounded-lg cursor-pointer"
                        >
                          Hapus Baris
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // VIEW: KELOLA MATA KULIAH
  if (view === 'matkul') {
    const sortedMatkul = [...matkulList].sort(
      (a, b) => (Number(a.semester) || 0) - (Number(b.semester) || 0)
    );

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
          onSubmit={handleTambahMatkul}
          className="bg-gray-50 p-5 border border-gray-200 rounded-2xl mb-6 space-y-4"
        >
          <h3 className="font-bold text-gray-800 text-sm">Tambah Mata Kuliah Baru</h3>
          <div>
            <label className="block text-xs font-bold text-gray-700 mb-1">Nama Mata Kuliah</label>
            <input
              type="text"
              value={matkulNama}
              onChange={(e) => setMatkulNama(e.target.value)}
              className="w-full bg-white border border-gray-300 px-3.5 py-2 rounded-xl text-sm"
              placeholder="mis: Rekayasa Web"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">Pilih Semester</label>
              <select
                value={matkulSmt}
                onChange={(e) => setMatkulSmt(e.target.value)}
                className="w-full bg-white border border-gray-300 px-3.5 py-2 rounded-xl text-sm font-bold"
              >
                {daftarSemester.map((smt) => (
                  <option key={smt} value={smt}>
                    Semester {smt}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Nama Dosen Pengampu
              </label>
              <input
                type="text"
                value={matkulDosen}
                onChange={(e) => setMatkulDosen(e.target.value)}
                className="w-full bg-white border border-gray-300 px-3.5 py-2 rounded-xl text-sm"
                placeholder="Nama Dosen Pengampu"
              />
            </div>
          </div>
          <button
            type="submit"
            className="bg-yellow-600 text-white px-5 py-2 rounded-xl font-bold hover:bg-yellow-700 transition text-sm inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Tambah Mata Kuliah</span>
          </button>
        </form>

        <h3 className="font-bold text-gray-800 mb-3">Daftar Mata Kuliah</h3>
        <div className="space-y-3">
          {sortedMatkul.map((item) => (
            <div
              key={item.id}
              className="flex flex-col sm:flex-row justify-between sm:items-center bg-white p-4 border border-gray-200 rounded-xl shadow-sm gap-3"
            >
              <div>
                <span className="bg-gray-100 text-gray-600 text-xs font-bold px-2 py-0.5 rounded mr-2 border">
                  SMT {item.semester || '-'}
                </span>
                <h4 className="font-bold text-gray-800 inline-block">{item.nama}</h4>
                <p className="text-xs text-gray-500 mt-1">{item.dosen}</p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => openModulManager(item)}
                  className="bg-blue-100 text-blue-800 px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-blue-200 transition cursor-pointer"
                >
                  Kelola Modul ({(item.modul || []).length})
                </button>
                <button
                  onClick={() => handleHapusMatkul(item.id, item.nama)}
                  className="bg-red-100 text-red-700 px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-red-200 transition cursor-pointer"
                >
                  Hapus
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // VIEW: KELOLA JADWAL KULIAH
  const sortedJadwal = [...jadwalList].sort((a, b) => {
    if (Number(a.semester) !== Number(b.semester)) return Number(a.semester) - Number(b.semester);
    if ((URUTAN_HARI[a.hari] || 99) !== (URUTAN_HARI[b.hari] || 99)) {
      return (URUTAN_HARI[a.hari] || 99) - (URUTAN_HARI[b.hari] || 99);
    }
    return (a.jam || '').localeCompare(b.jam || '');
  });

  return (
    <div className="animate-fade-in">
      <button
        onClick={onBack}
        className="mb-5 text-sm text-red-700 font-bold hover:underline flex items-center gap-1.5 bg-red-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Kembali ke Menu Utama</span>
      </button>

      {/* Buka Semester Baru */}
      <form
        onSubmit={handleTambahSemester}
        className="mb-6 bg-indigo-50 p-4 rounded-xl border border-indigo-200 flex flex-col sm:flex-row gap-3 items-end"
      >
        <div className="flex-1 w-full">
          <label className="block font-bold text-indigo-900 mb-1 text-xs">
            Buka Daftar Semester Baru (Aktif saat ini: Semester {aktifSmt})
          </label>
          <input
            type="number"
            value={smtBaru}
            onChange={(e) => setSmtBaru(e.target.value)}
            className="w-full sm:w-48 px-3.5 py-2 bg-white border border-indigo-300 rounded-xl text-sm"
            placeholder="Contoh angka: 4"
          />
        </div>
        <button
          type="submit"
          className="bg-indigo-700 hover:bg-indigo-800 text-white font-bold px-4 py-2 rounded-xl transition w-full sm:w-auto text-sm h-[38px] cursor-pointer"
        >
          + Tambah Semester
        </button>
      </form>

      {/* Tambah Jadwal */}
      <form
        onSubmit={handleTambahJadwal}
        className="mb-6 bg-gray-50 p-4 rounded-xl border border-gray-200"
      >
        <h4 className="font-bold text-gray-700 mb-3 text-sm">Tambah Jadwal Mata Kuliah</h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
          <select
            value={jadwalSmt}
            onChange={(e) => setJadwalSmt(e.target.value)}
            className="px-3.5 py-2 border border-gray-300 bg-white rounded-xl text-sm font-bold"
          >
            {daftarSemester.map((smt) => (
              <option key={smt} value={smt}>
                Semester {smt}
              </option>
            ))}
          </select>

          <select
            value={jadwalHari}
            onChange={(e) => setJadwalHari(e.target.value)}
            className="px-3.5 py-2 border border-gray-300 bg-white rounded-xl text-sm"
          >
            {Object.keys(URUTAN_HARI).map((h) => (
              <option key={h} value={h}>
                {h}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={jadwalJam}
            onChange={(e) => setJadwalJam(e.target.value)}
            className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm sm:col-span-2"
            placeholder="Jam (mis: 08:00 - 10:30)"
          />
          <input
            type="text"
            value={jadwalMatkul}
            onChange={(e) => setJadwalMatkul(e.target.value)}
            className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm sm:col-span-2"
            placeholder="Mata Kuliah"
          />
          <input
            type="text"
            value={jadwalDosen}
            onChange={(e) => setJadwalDosen(e.target.value)}
            className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
            placeholder="Dosen Pengampu"
          />
          <input
            type="text"
            value={jadwalRuang}
            onChange={(e) => setJadwalRuang(e.target.value)}
            className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
            placeholder="Ruangan (mis: V.441)"
          />
        </div>
        <button
          type="submit"
          className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-4 py-2 rounded-xl transition shadow-sm text-sm cursor-pointer"
        >
          + Tambah Jadwal
        </button>
      </form>

      <h3 className="font-bold text-gray-800 mb-3">Master Data Jadwal Perkuliahan</h3>
      <div className="overflow-x-auto border rounded-xl border-gray-200">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">Smt</th>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">Hari</th>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">Jam</th>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">Mata Kuliah</th>
              <th className="px-4 py-3 text-right text-xs font-bold text-gray-700 uppercase">Aksi</th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {sortedJadwal.length === 0 ? (
              <tr>
                <td colSpan="5" className="px-6 py-8 text-center text-sm text-gray-400">
                  Belum ada jadwal yang ditambahkan.
                </td>
              </tr>
            ) : (
              sortedJadwal.map((item) => (
                <tr key={item.id} className="hover:bg-gray-50 transition">
                  <td className="px-4 py-3 whitespace-nowrap text-sm font-bold text-indigo-700">
                    SMT {item.semester}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-sm font-bold text-gray-800">
                    {item.hari}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-600">{item.jam}</td>
                  <td className="px-4 py-3 text-sm font-medium text-gray-900">
                    {item.matkul}
                    <div className="text-xs text-gray-500">
                      {item.dosen} • Ruang {item.ruang}
                    </div>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-right">
                    <button
                      onClick={() => handleHapusJadwal(item.id)}
                      className="text-xs bg-red-100 text-red-700 px-3 py-1.5 rounded-lg font-bold hover:bg-red-200 transition inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Hapus</span>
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