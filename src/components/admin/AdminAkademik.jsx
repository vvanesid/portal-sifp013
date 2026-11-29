import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import {
  ArrowLeft,
  Plus,
  Trash2,
  Upload,
  Loader2,
  ExternalLink,
  Edit3,
  Check,
  X,
} from 'lucide-react';

const URUTAN_HARI = { Senin: 1, Selasa: 2, Rabu: 3, Kamis: 4, Jumat: 5, Sabtu: 6 };
const STATUS_KELAS_OPTIONS = ['Offline', 'Online', 'Diliburkan'];
const TIPE_MODUL_OPTIONS = ['Materi', 'Rangkuman', 'Soal UTS/UAS'];

const TEMPLATE_JAM = [
  '07:10 - 08:50',
  '08:50 - 10:30',
  '10:30 - 12:10',
  '13:00 - 14:40',
  '14:40 - 16:20',
];

function getStatusKelasSelectStyle(status) {
  switch (status) {
    case 'Online':
      return 'bg-sky-100 text-sky-800 border-sky-200';
    case 'Diliburkan':
      return 'bg-red-100 text-red-700 border-red-200';
    default:
      return 'bg-emerald-100 text-emerald-800 border-emerald-200';
  }
}

function BulkImportJadwal({ semesterAktif, onSuccess, showAlert }) {
  const [rawText, setRawText] = useState('');
  const [loading, setLoading] = useState(false);

  const handleBulkImport = async (e) => {
    e.preventDefault();
    const lines = rawText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      return showAlert('Tempel minimal 1 baris jadwal dulu!', 'error');
    }

    const payload = [];
    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split('|').map((p) => p.trim());
      if (parts.length < 3) {
        return showAlert(
          `Format baris ke-${i + 1} salah. Gunakan: Hari | Jam | Mata Kuliah | Dosen | Ruang`,
          'error'
        );
      }

      payload.push({
        semester: Number(semesterAktif),
        hari: parts[0],
        jam: parts[1],
        matkul: parts[2],
        dosen: parts[3] || '-',
        ruang: parts[4] || '-',
        status_kelas: 'Offline',
        catatan_kelas: '',
      });
    }

    setLoading(true);
    const { error } = await supabase.from('jadwal_kuliah').insert(payload);
    setLoading(false);

    if (error) {
      return showAlert('Gagal impor jadwal: ' + error.message, 'error');
    }

    setRawText('');
    showAlert(`${payload.length} jadwal berhasil diimpor ke Semester ${semesterAktif}!`, 'sukses');
    if (onSuccess) onSuccess();
  };

  return (
    <form
      onSubmit={handleBulkImport}
      className="bg-indigo-50/70 p-4 rounded-2xl border border-indigo-200 mb-6 space-y-3"
    >
      <div className="flex items-center justify-between">
        <h4 className="font-bold text-indigo-950 text-sm">
          Impor Jadwal Massal (Semester {semesterAktif})
        </h4>
        <span className="text-[11px] font-semibold text-indigo-700">
          1 baris = 1 mata kuliah
        </span>
      </div>

      <textarea
        rows="4"
        value={rawText}
        onChange={(e) => setRawText(e.target.value)}
        placeholder={`Format: Hari | Jam | Mata Kuliah | Dosen | Ruang\nContoh:\nSenin | 08.50 - 10.30 | Rekayasa Web | Santosa Wijayanto | V.1034`}
        className="w-full p-3 bg-white border border-indigo-200 rounded-xl text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
      />

      <button
        type="submit"
        disabled={loading}
        className="bg-indigo-700 hover:bg-indigo-800 text-white font-bold px-4 py-2 rounded-xl text-xs inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60"
      >
        {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
        <span>Impor Semua Baris</span>
      </button>
    </form>
  );
}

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
  const [modulTipe, setModulTipe] = useState('Materi');
  const [modulJudul, setModulJudul] = useState('');
  const [modulLink, setModulLink] = useState('');

  // State Jadwal Kuliah
  const [jadwalList, setJadwalList] = useState([]);
  const [smtBaru, setSmtBaru] = useState('');
  const [jadwalSmt, setJadwalSmt] = useState(3);
  const [jadwalHari, setJadwalHari] = useState('Senin');
  const [jadwalJam, setJadwalJam] = useState(TEMPLATE_JAM[0]);
  const [isCustomJam, setIsCustomJam] = useState(false);
  const [jadwalMatkul, setJadwalMatkul] = useState('');
  const [isCustomMatkul, setIsCustomMatkul] = useState(false);
  const [jadwalDosen, setJadwalDosen] = useState('');
  const [jadwalRuang, setJadwalRuang] = useState('V. 001');
  const [jadwalStatusKelas, setJadwalStatusKelas] = useState('Offline');
  const [jadwalCatatanKelas, setJadwalCatatanKelas] = useState('');

  // Inline edit catatan status harian
  const [editingNoteId, setEditingNoteId] = useState(null);
  const [editNoteText, setEditNoteText] = useState('');

  const daftarRuangan = useMemo(
    () =>
      Array.from({ length: 1100 }, (_, i) => {
        const num = i + 1;
        return `V. ${num < 1000 ? String(num).padStart(3, '0') : num}`;
      }),
    []
  );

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

  const matkulPerSemester = useMemo(
    () => matkulList.filter((m) => Number(m.semester) === Number(jadwalSmt)),
    [matkulList, jadwalSmt]
  );

  const daftarDosenUnik = useMemo(() => {
    const setDosen = new Set(
      matkulList
        .map((m) => (m.dosen || '').trim())
        .filter((d) => d && d !== 'Belum ditentukan')
    );
    return Array.from(setDosen);
  }, [matkulList]);

  useEffect(() => {
    if (matkulPerSemester.length > 0) {
      setIsCustomMatkul(false);
      setJadwalMatkul(matkulPerSemester[0].nama);
      setJadwalDosen(matkulPerSemester[0].dosen || '');
    } else {
      setIsCustomMatkul(true);
      setJadwalMatkul('');
      setJadwalDosen('');
    }
  }, [jadwalSmt, matkulPerSemester]);

  const handleSelectMatkulDropdown = (val) => {
    if (val === '__MANUAL__') {
      setIsCustomMatkul(true);
      setJadwalMatkul('');
      setJadwalDosen('');
      return;
    }

    setIsCustomMatkul(false);
    setJadwalMatkul(val);
    const found = matkulPerSemester.find((m) => m.nama === val);
    if (found) {
      setJadwalDosen(found.dosen || '');
    }
  };

  const handleSelectJamDropdown = (val) => {
    if (val === '__MANUAL__') {
      setIsCustomJam(true);
      setJadwalJam('');
    } else {
      setIsCustomJam(false);
      setJadwalJam(val);
    }
  };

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
    setModulTipe('Materi');
    setView('modul');
  };

  const selectedMatkul = matkulList.find((m) => m.id === selectedMatkulId);

  const handleTambahModul = async (e) => {
    e.preventDefault();
    if (!selectedMatkul || modulKe === '' || !modulJudul.trim()) {
      return showAlert('Pertemuan dan Judul tidak boleh kosong!', 'error');
    }

    const updatedModuls = [
      ...(selectedMatkul.modul || []),
      {
        ke: Number(modulKe),
        tipe: modulTipe,
        judul: modulJudul.trim(),
        link: modulLink.trim(),
      },
    ];

    const { error } = await supabase
      .from('matkul')
      .update({ modul: updatedModuls })
      .eq('id', selectedMatkul.id);

    if (error) return showAlert('Gagal menyimpan: ' + error.message, 'error');
    setModulJudul('');
    setModulLink('');
    if (modulTipe === 'Materi') {
      setModulKe(Number(modulKe) + 1);
    }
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
        status_kelas: jadwalStatusKelas,
        catatan_kelas: jadwalCatatanKelas.trim(),
      },
    ]);

    if (error) return showAlert('Gagal: ' + error.message, 'error');
    if (isCustomMatkul) setJadwalMatkul('');
    setJadwalStatusKelas('Offline');
    setJadwalCatatanKelas('');
    fetchData();
    showAlert('Jadwal berhasil ditambahkan!', 'sukses');
  };

  const handleQuickStatusKelas = async (id, statusBaru) => {
    const { error } = await supabase
      .from('jadwal_kuliah')
      .update({ status_kelas: statusBaru })
      .eq('id', id);

    if (error) return showAlert('Gagal mengubah status kelas: ' + error.message, 'error');
    fetchData();
    showAlert(`Status perkuliahan diubah menjadi "${statusBaru}"!`, 'sukses');
  };

  const handleSaveCatatanKelas = async (id) => {
    const { error } = await supabase
      .from('jadwal_kuliah')
      .update({ catatan_kelas: editNoteText.trim() })
      .eq('id', id);

    if (error) return showAlert('Gagal menyimpan info kelas: ' + error.message, 'error');
    setEditingNoteId(null);
    fetchData();
    showAlert('Catatan/link perkuliahan diperbarui!', 'sukses');
  };

  const handleHapusJadwal = (id) => {
    showConfirm('Yakin menghapus jadwal ini?', async () => {
      await supabase.from('jadwal_kuliah').delete().eq('id', id);
      fetchData();
    });
  };

  // VIEW: KELOLA MODUL & BANK MATERI MATKUL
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
            <h3 className="font-bold text-gray-800">
              Kelola Bank Materi & Arsip Soal: {selectedMatkul.nama}
            </h3>
          </div>

          <form onSubmit={handleTambahModul} className="p-4 bg-gray-50 border-b border-gray-200">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <input
                type="number"
                value={modulKe}
                onChange={(e) => setModulKe(e.target.value)}
                className="sm:col-span-2 px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                placeholder="Pert."
                title="Isi 0 jika arsip ujian umum"
              />
              <select
                value={modulTipe}
                onChange={(e) => setModulTipe(e.target.value)}
                className="sm:col-span-3 px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold text-blue-900"
              >
                {TIPE_MODUL_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={modulJudul}
                onChange={(e) => setModulJudul(e.target.value)}
                className="sm:col-span-4 px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                placeholder="Judul Materi / Arsip Soal..."
              />
              <input
                type="url"
                value={modulLink}
                onChange={(e) => setModulLink(e.target.value)}
                className="sm:col-span-3 px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                placeholder="Link G-Drive / Web..."
              />
            </div>
            <button
              type="submit"
              className="mt-3 bg-blue-700 hover:bg-blue-800 text-white font-bold px-4 py-2 rounded-xl transition shadow-sm text-sm cursor-pointer"
            >
              + Simpan ke Bank Materi
            </button>
          </form>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-white">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-bold text-gray-700 w-24">Pert.</th>
                  <th className="px-6 py-3 text-left text-xs font-bold text-gray-700 w-36">Tipe</th>
                  <th className="px-6 py-3 text-left text-xs font-bold text-gray-700">
                    Judul & Tautan
                  </th>
                  <th className="px-6 py-3 text-right text-xs font-bold text-gray-700 w-28">Aksi</th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {moduls.length === 0 ? (
                  <tr>
                    <td colSpan="4" className="px-6 py-8 text-center text-sm text-gray-500">
                      Belum ada materi atau arsip soal ditambahkan.
                    </td>
                  </tr>
                ) : (
                  moduls.map((m, idx) => (
                    <tr key={idx} className="hover:bg-gray-50 transition">
                      <td className="px-6 py-4 whitespace-nowrap text-sm font-bold text-gray-700">
                        {Number(m.ke) === 0 ? 'Umum' : `Pert. ${m.ke}`}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span className="text-xs font-bold bg-blue-50 text-blue-800 border border-blue-200 px-2.5 py-0.5 rounded-full">
                          {m.tipe || 'Materi'}
                        </span>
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
                  Kelola Modul & Soal ({(item.modul || []).length})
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

      {/* Impor Jadwal Massal */}
      <BulkImportJadwal semesterAktif={jadwalSmt} onSuccess={fetchData} showAlert={showAlert} />

      {/* Tambah Jadwal */}
      <form
        onSubmit={handleTambahJadwal}
        className="mb-6 bg-gray-50 p-5 rounded-2xl border border-gray-200"
      >
        <h4 className="font-bold text-gray-800 mb-4 text-sm">Tambah Jadwal Mata Kuliah</h4>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 mb-4">
          <div>
            <label className="block text-xs font-bold text-gray-600 mb-1">Semester</label>
            <select
              value={jadwalSmt}
              onChange={(e) => setJadwalSmt(e.target.value)}
              className="w-full px-3.5 py-2 border border-gray-300 bg-white rounded-xl text-sm font-bold"
            >
              {daftarSemester.map((smt) => (
                <option key={smt} value={smt}>
                  Semester {smt}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-gray-600 mb-1">Hari</label>
            <select
              value={jadwalHari}
              onChange={(e) => setJadwalHari(e.target.value)}
              className="w-full px-3.5 py-2 border border-gray-300 bg-white rounded-xl text-sm font-medium"
            >
              {Object.keys(URUTAN_HARI).map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-bold text-gray-600 mb-1">
              Jam Kuliah (Sesi 100 Menit • 12:10–13:00 Istirahat)
            </label>
            {!isCustomJam ? (
              <select
                value={jadwalJam}
                onChange={(e) => handleSelectJamDropdown(e.target.value)}
                className="w-full px-3.5 py-2 border border-gray-300 bg-white rounded-xl text-sm font-medium"
              >
                {TEMPLATE_JAM.map((slot) => (
                  <option key={slot} value={slot}>
                    {slot}
                  </option>
                ))}
                <option value="__MANUAL__">+ Ketik Jam Manual...</option>
              </select>
            ) : (
              <div className="flex gap-2">
                <input
                  type="text"
                  value={jadwalJam}
                  onChange={(e) => setJadwalJam(e.target.value)}
                  className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                  placeholder="mis: 16:20 - 18:00"
                />
                <button
                  type="button"
                  onClick={() => {
                    setIsCustomJam(false);
                    setJadwalJam(TEMPLATE_JAM[0]);
                  }}
                  className="text-xs bg-gray-200 hover:bg-gray-300 text-gray-700 font-bold px-3 rounded-xl whitespace-nowrap cursor-pointer"
                >
                  Template
                </button>
              </div>
            )}
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-bold text-gray-600 mb-1">
              Mata Kuliah (Semester {jadwalSmt})
            </label>
            {matkulPerSemester.length > 0 && !isCustomMatkul ? (
              <select
                value={jadwalMatkul}
                onChange={(e) => handleSelectMatkulDropdown(e.target.value)}
                className="w-full px-3.5 py-2 border border-gray-300 bg-white rounded-xl text-sm font-medium"
              >
                {matkulPerSemester.map((m) => (
                  <option key={m.id} value={m.nama}>
                    {m.nama}
                  </option>
                ))}
                <option value="__MANUAL__">+ Ketik Mata Kuliah Manual...</option>
              </select>
            ) : (
              <div className="flex gap-2">
                <input
                  type="text"
                  value={jadwalMatkul}
                  onChange={(e) => setJadwalMatkul(e.target.value)}
                  className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
                  placeholder={
                    matkulPerSemester.length === 0
                      ? `Belum ada matkul di SMT ${jadwalSmt}, ketik manual...`
                      : 'Nama Mata Kuliah...'
                  }
                />
                {matkulPerSemester.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsCustomMatkul(false);
                      setJadwalMatkul(matkulPerSemester[0].nama);
                      setJadwalDosen(matkulPerSemester[0].dosen || '');
                    }}
                    className="text-xs bg-gray-200 hover:bg-gray-300 text-gray-700 font-bold px-3 rounded-xl whitespace-nowrap cursor-pointer"
                  >
                    Daftar
                  </button>
                )}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-bold text-gray-600 mb-1">Dosen Pengampu</label>
            <input
              type="text"
              list="daftar-dosen-saran"
              value={jadwalDosen}
              onChange={(e) => setJadwalDosen(e.target.value)}
              className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              placeholder="Pilih / ketik dosen..."
            />
            <datalist id="daftar-dosen-saran">
              {daftarDosenUnik.map((dosen) => (
                <option key={dosen} value={dosen} />
              ))}
            </datalist>
          </div>

          <div>
            <label className="block text-xs font-bold text-gray-600 mb-1">
              Ruangan (V. 001 – V. 1100)
            </label>
            <input
              type="text"
              list="daftar-ruangan-viktor"
              value={jadwalRuang}
              onChange={(e) => setJadwalRuang(e.target.value)}
              onFocus={(e) => e.target.select()}
              className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-medium"
              placeholder="Pilih / ketik ruang..."
            />
            <datalist id="daftar-ruangan-viktor">
              {daftarRuangan.map((ruang) => (
                <option key={ruang} value={ruang} />
              ))}
            </datalist>
          </div>

          <div>
            <label className="block text-xs font-bold text-gray-600 mb-1">Status Awal Kelas</label>
            <select
              value={jadwalStatusKelas}
              onChange={(e) => setJadwalStatusKelas(e.target.value)}
              className="w-full px-3.5 py-2 border border-gray-300 bg-white rounded-xl text-sm font-bold"
            >
              {STATUS_KELAS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-3">
            <label className="block text-xs font-bold text-gray-600 mb-1">
              Info Tambahan / Link Zoom / Mentari (Opsional)
            </label>
            <input
              type="text"
              value={jadwalCatatanKelas}
              onChange={(e) => setJadwalCatatanKelas(e.target.value)}
              className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              placeholder="mis: https://zoom.us/j/... atau Diskusi di Mentari Pertemuan 5"
            />
          </div>
        </div>

        <button
          type="submit"
          className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-5 py-2.5 rounded-xl transition shadow-sm text-sm inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Tambah Jadwal</span>
        </button>
      </form>

      <h3 className="font-bold text-gray-800 mb-3">
        Master Data Jadwal & Status Perkuliahan Harian (Live)
      </h3>
      <div className="overflow-x-auto border rounded-xl border-gray-200">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">Smt</th>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                Hari & Jam
              </th>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                Mata Kuliah & Info
              </th>
              <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                Status Hari Ini
              </th>
              <th className="px-4 py-3 text-right text-xs font-bold text-gray-700 uppercase">
                Aksi
              </th>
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
              sortedJadwal.map((item) => {
                const currentStatus = item.status_kelas || 'Offline';
                const isEditingNote = editingNoteId === item.id;

                return (
                  <tr key={item.id} className="hover:bg-gray-50 transition">
                    <td className="px-4 py-3 whitespace-nowrap text-sm font-bold text-indigo-700">
                      SMT {item.semester}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="text-sm font-bold text-gray-800">{item.hari}</div>
                      <div className="text-xs text-gray-500">{item.jam}</div>
                    </td>
                    <td className="px-4 py-3 text-sm font-medium text-gray-900">
                      <div>{item.matkul}</div>
                      <div className="text-xs text-gray-500">
                        {item.dosen} • Ruang {item.ruang}
                      </div>

                      {!isEditingNote ? (
                        <div className="mt-1 flex items-center gap-2">
                          {item.catatan_kelas ? (
                            <span className="text-[11px] bg-amber-50 text-amber-900 border border-amber-200 px-2 py-0.5 rounded">
                              {item.catatan_kelas}
                            </span>
                          ) : (
                            <span className="text-[11px] text-gray-400">Tanpa catatan/link</span>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNoteId(item.id);
                              setEditNoteText(item.catatan_kelas || '');
                            }}
                            className="text-[11px] text-indigo-700 hover:underline font-bold inline-flex items-center gap-0.5 cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>Ubah Info</span>
                          </button>
                        </div>
                      ) : (
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editNoteText}
                            onChange={(e) => setEditNoteText(e.target.value)}
                            placeholder="Link Zoom/Mentari atau info dosen..."
                            className="flex-1 px-2.5 py-1 bg-white border border-indigo-300 rounded-lg text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => handleSaveCatatanKelas(item.id)}
                            className="p-1.5 bg-indigo-700 text-white rounded-lg hover:bg-indigo-800 cursor-pointer"
                            title="Simpan"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingNoteId(null)}
                            className="p-1.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 cursor-pointer"
                            title="Batal"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <select
                        value={currentStatus}
                        onChange={(e) => handleQuickStatusKelas(item.id, e.target.value)}
                        className={`text-xs font-bold px-2.5 py-1.5 rounded-lg border cursor-pointer focus:outline-none ${getStatusKelasSelectStyle(
                          currentStatus
                        )}`}
                      >
                        {STATUS_KELAS_OPTIONS.map((st) => (
                          <option key={st} value={st} className="bg-white text-gray-800">
                            {st}
                          </option>
                        ))}
                      </select>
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
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}