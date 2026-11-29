import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { ArrowLeft, Plus, Trash2, Download } from 'lucide-react';

const KATEGORI_TUGAS = ['MENTARI', 'Mandiri', 'Kelompok'];
const LABEL_TUGAS = ['Project', 'Tulis', 'Digital/Online', 'MENTARI'];

export default function AdminFiturKelas({ initialView, onBack, showAlert, showConfirm }) {
  // 'tugas' | 'kas' | 'pengurus'
  const [daftarSemester, setDaftarSemester] = useState([1, 2, 3]);
  const [matkulList, setMatkulList] = useState([]);
  const [mahasiswaList, setMahasiswaList] = useState([]);

  // State Tugas
  const [tugasList, setTugasList] = useState([]);
  const [tSmt, setTSmt] = useState(3);
  const [tMatkul, setTMatkul] = useState('');
  const [tKategori, setTKategori] = useState('Mentari');
  const [tLabel, setTLabel] = useState('Digital/Online');
  const [tJudul, setTJudul] = useState('');
  const [tDesk, setTDesk] = useState('');
  const [tDeadline, setTDeadline] = useState('');
  const [tLink, setTLink] = useState('');

  // State Kas Kelas
  const [transaksiList, setTransaksiList] = useState([]);
  const [kasTipe, setKasTipe] = useState('masuk');
  const [kasKet, setKasKet] = useState('');
  const [kasNominal, setKasNominal] = useState('');
  const [kasTanggal, setKasTanggal] = useState(() => new Date().toISOString().split('T')[0]);

  const [iuranList, setIuranList] = useState([]);
  const [iuranPeriode, setIuranPeriode] = useState('Kas Bulan Ini');
  const [iuranNominal, setIuranNominal] = useState('10000');

  // State Pengurus
  const [pengurusList, setPengurusList] = useState([]);
  const [jabatanBaru, setJabatanBaru] = useState('');
  const [namaPengurusBaru, setNamaPengurusBaru] = useState('');

  const fetchAll = async () => {
    const [setRes, matkulRes, mhsRes, tugasRes, trxRes, iuranRes, pengRes] = await Promise.all([
      supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
      supabase.from('matkul').select('*'),
      supabase.from('mahasiswa').select('*').order('no', { ascending: true }),
      supabase.from('tugas_kuliah').select('*').order('deadline', { ascending: true }),
      supabase.from('kas_transaksi').select('*').order('tanggal', { ascending: false }),
      supabase.from('kas_iuran').select('*').order('nama', { ascending: true }),
      supabase.from('pengaturan').select('data').eq('id', 'pengurus_kelas').maybeSingle(),
    ]);

    if (setRes.data?.data) {
      setDaftarSemester(setRes.data.data.list || [1, 2, 3]);
      setTSmt(setRes.data.data.aktif || 3);
    }
    if (matkulRes.data) setMatkulList(matkulRes.data);
    if (mhsRes.data) setMahasiswaList(mhsRes.data);
    if (tugasRes.data) setTugasList(tugasRes.data);
    if (trxRes.data) setTransaksiList(trxRes.data);
    if (iuranRes.data) setIuranList(iuranRes.data);
    if (pengRes.data?.data?.items) setPengurusList(pengRes.data.data.items);
  };

  useEffect(() => {
    fetchAll();
  }, []);

  // --- CRUD TUGAS ---
  const handleTambahTugas = async (e) => {
    e.preventDefault();
    if (!tMatkul.trim() || !tJudul.trim() || !tDeadline) {
      return showAlert('Mata kuliah, judul tugas, dan deadline wajib diisi!', 'error');
    }

    const { error } = await supabase.from('tugas_kuliah').insert([
      {
        semester: Number(tSmt),
        matkul: tMatkul.trim(),
        kategori: tKategori,
        label: tLabel,
        judul: tJudul.trim(),
        deskripsi: tDesk.trim(),
        deadline: new Date(tDeadline).toISOString(),
        link_kumpul: tLink.trim(),
      },
    ]);

    if (error) return showAlert('Gagal menyimpan tugas: ' + error.message, 'error');
    setTJudul('');
    setTDesk('');
    setTDeadline('');
    setTLink('');
    fetchAll();
    showAlert('Tugas baru berhasil ditambahkan!', 'sukses');
  };

  const handleHapusTugas = (id) => {
    showConfirm('Yakin ingin menghapus tugas ini?', async () => {
      await supabase.from('tugas_kuliah').delete().eq('id', id);
      fetchAll();
    });
  };

  // --- CRUD KAS KELAS ---
  const handleTambahTransaksi = async (e) => {
    e.preventDefault();
    const nom = parseInt(kasNominal, 10);
    if (!kasKet.trim() || !nom || nom <= 0) {
      return showAlert('Keterangan dan nominal valid wajib diisi!', 'error');
    }

    const { error } = await supabase.from('kas_transaksi').insert([
      {
        tanggal: kasTanggal,
        tipe: kasTipe,
        keterangan: kasKet.trim(),
        nominal: nom,
      },
    ]);

    if (error) return showAlert('Gagal mencatat kas: ' + error.message, 'error');
    setKasKet('');
    setKasNominal('');
    fetchAll();
    showAlert('Transaksi kas berhasil dicatat!', 'sukses');
  };

  const handleHapusTransaksi = (id) => {
    showConfirm('Yakin menghapus catatan transaksi kas ini?', async () => {
      await supabase.from('kas_transaksi').delete().eq('id', id);
      fetchAll();
    });
  };

  const handleGenerateIuran = () => {
    const nom = parseInt(iuranNominal, 10);
    if (!iuranPeriode.trim() || !nom || mahasiswaList.length === 0) {
      return showAlert('Pastikan nama periode, nominal, dan data mahasiswa terisi!', 'error');
    }

    showConfirm(
      `Buat tagihan iuran "${iuranPeriode}" (Rp ${nom.toLocaleString('id-ID')}) untuk ${mahasiswaList.length} mahasiswa?`,
      async () => {
        const rows = mahasiswaList.map((m) => ({
          nama: m.nama,
          nim: m.nim,
          periode: iuranPeriode.trim(),
          nominal: nom,
          status: 'BELUM',
        }));

        const { error } = await supabase.from('kas_iuran').insert(rows);
        if (error) return showAlert('Gagal membuat iuran: ' + error.message, 'error');
        fetchAll();
        showAlert('Daftar iuran kas berhasil dibuat!', 'sukses');
      }
    );
  };

  const handleToggleIuran = async (row) => {
    const nextStatus = row.status === 'LUNAS' ? 'BELUM' : 'LUNAS';
    await supabase.from('kas_iuran').update({ status: nextStatus }).eq('id', row.id);
    fetchAll();
  };

  const handleHapusIuran = async (id) => {
    await supabase.from('kas_iuran').delete().eq('id', id);
    fetchAll();
  };

  // --- CRUD PENGURUS KELAS ---
  const handleTambahPengurus = async (e) => {
    e.preventDefault();
    if (!jabatanBaru.trim() || !namaPengurusBaru.trim()) {
      return showAlert('Jabatan dan nama mahasiswa wajib diisi!', 'error');
    }

    const updated = [
      ...pengurusList,
      { jabatan: jabatanBaru.trim(), nama: namaPengurusBaru.trim() },
    ];
    const { error } = await supabase.from('pengaturan').upsert({
      id: 'pengurus_kelas',
      data: { items: updated },
    });

    if (error) return showAlert('Gagal menyimpan pengurus: ' + error.message, 'error');
    setJabatanBaru('');
    setNamaPengurusBaru('');
    fetchAll();
  };

  const handleHapusPengurus = async (idx) => {
    const updated = pengurusList.filter((_, i) => i !== idx);
    await supabase.from('pengaturan').upsert({
      id: 'pengurus_kelas',
      data: { items: updated },
    });
    fetchAll();
  };

  // VIEW: KELOLA TUGAS
  if (initialView === 'tugas') {
    const matkulSmt = matkulList.filter((m) => Number(m.semester) === Number(tSmt));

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
          onSubmit={handleTambahTugas}
          className="bg-gray-50 p-5 rounded-2xl border border-gray-200 mb-6 space-y-3"
        >
          <h3 className="font-bold text-gray-800 text-sm">Tambah Tugas & Deadline Baru</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-gray-600 mb-1">Semester</label>
              <select
                value={tSmt}
                onChange={(e) => setTSmt(e.target.value)}
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold"
              >
                {daftarSemester.map((s) => (
                  <option key={s} value={s}>
                    Semester {s}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-gray-600 mb-1">
                Kategori Tugas
              </label>
              <select
                value={tKategori}
                onChange={(e) => setTKategori(e.target.value)}
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold text-blue-900"
              >
                {KATEGORI_TUGAS.map((kat) => (
                  <option key={kat} value={kat}>
                    {kat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-gray-600 mb-1">
                Label Bentuk Tugas
              </label>
              <select
                value={tLabel}
                onChange={(e) => setTLabel(e.target.value)}
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold text-indigo-900"
              >
                {LABEL_TUGAS.map((lbl) => (
                  <option key={lbl} value={lbl}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-gray-600 mb-1">Deadline</label>
              <input
                type="datetime-local"
                value={tDeadline}
                onChange={(e) => setTDeadline(e.target.value)}
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-gray-600 mb-1">Mata Kuliah</label>
              <input
                type="text"
                list="matkul-tugas-list"
                value={tMatkul}
                onChange={(e) => setTMatkul(e.target.value)}
                placeholder="Pilih / ketik Mata Kuliah..."
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              />
              <datalist id="matkul-tugas-list">
                {matkulSmt.map((m) => (
                  <option key={m.id} value={m.nama} />
                ))}
              </datalist>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-gray-600 mb-1">Judul Tugas</label>
              <input
                type="text"
                value={tJudul}
                onChange={(e) => setTJudul(e.target.value)}
                placeholder="mis: Forum Diskusi Pertemuan 14 / Makalah ERD"
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-gray-600 mb-1">
                Catatan / Ketentuan (Opsional)
              </label>
              <input
                type="text"
                value={tDesk}
                onChange={(e) => setTDesk(e.target.value)}
                placeholder="Ketentuan format file, minimal halaman, dll..."
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-gray-600 mb-1">
                Link Pengumpulan (Opsional)
              </label>
              <input
                type="url"
                value={tLink}
                onChange={(e) => setTLink(e.target.value)}
                placeholder="https://mentari.unpam.ac.id/... atau GForm"
                className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
              />
            </div>
          </div>

          <button
            type="submit"
            className="bg-orange-600 hover:bg-orange-700 text-white font-bold px-5 py-2 rounded-xl text-sm inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Simpan Tugas</span>
          </button>
        </form>

        <div className="space-y-2.5">
          {tugasList.map((t) => (
            <div
              key={t.id}
              className="p-4 bg-white border border-gray-200 rounded-xl flex items-center justify-between gap-3"
            >
              <div>
                <div className="flex flex-wrap items-center gap-1.5 mb-1">
                  <span className="text-xs font-bold text-orange-700">
                    SMT {t.semester} • {t.matkul}
                  </span>
                  <span className="text-[11px] font-bold bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full">
                    {t.kategori || 'Mentari'}
                  </span>
                  <span className="text-[11px] font-bold bg-indigo-100 text-indigo-800 px-2 py-0.5 rounded-full">
                    {t.label || 'Digital/Online'}
                  </span>
                </div>
                <h4 className="font-bold text-gray-800 text-sm">{t.judul}</h4>
                <p className="text-xs text-gray-500">
                  Deadline: {new Date(t.deadline).toLocaleString('id-ID')}
                </p>
              </div>
              <button
                onClick={() => handleHapusTugas(t.id)}
                className="text-xs bg-red-100 text-red-700 font-bold px-3 py-1.5 rounded-lg hover:bg-red-200 cursor-pointer"
              >
                Hapus
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // VIEW: KELOLA KAS KELAS
  if (initialView === 'kas') {
    return (
      <div className="animate-fade-in space-y-6">
        <button
          onClick={onBack}
          className="text-sm text-red-700 font-bold hover:underline flex items-center gap-1.5 bg-red-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Menu Admin</span>
        </button>

        <form
          onSubmit={handleTambahTransaksi}
          className="bg-gray-50 p-5 rounded-2xl border border-gray-200 space-y-3"
        >
          <h3 className="font-bold text-gray-800 text-sm">Catat Pemasukan / Pengeluaran Kas</h3>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <select
              value={kasTipe}
              onChange={(e) => setKasTipe(e.target.value)}
              className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold"
            >
              <option value="masuk">Pemasukan (+)</option>
              <option value="keluar">Pengeluaran (-)</option>
            </select>
            <input
              type="date"
              value={kasTanggal}
              onChange={(e) => setKasTanggal(e.target.value)}
              className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
            />
            <input
              type="number"
              value={kasNominal}
              onChange={(e) => setKasNominal(e.target.value)}
              placeholder="Nominal (Rp)"
              className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
            />
            <input
              type="text"
              value={kasKet}
              onChange={(e) => setKasKet(e.target.value)}
              placeholder="Keterangan transaksi..."
              className="px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm sm:col-span-4"
            />
          </div>
          <button
            type="submit"
            className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold px-5 py-2 rounded-xl text-sm inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Simpan Transaksi Kas</span>
          </button>
        </form>

        <div className="space-y-2">
          <h4 className="font-bold text-gray-800 text-sm">Riwayat Mutasi Kas</h4>
          {transaksiList.map((t) => (
            <div
              key={t.id}
              className="p-3 bg-white border border-gray-200 rounded-xl flex items-center justify-between text-sm"
            >
              <div>
                <span className="font-bold text-gray-800">{t.keterangan}</span>
                <span className="text-xs text-gray-400 ml-2">({t.tanggal})</span>
              </div>
              <div className="flex items-center gap-3">
                <span
                  className={`font-bold ${
                    t.tipe === 'masuk' ? 'text-emerald-700' : 'text-red-600'
                  }`}
                >
                  {t.tipe === 'masuk' ? '+' : '-'} Rp {Number(t.nominal).toLocaleString('id-ID')}
                </span>
                <button
                  onClick={() => handleHapusTransaksi(t.id)}
                  className="text-xs text-red-600 hover:underline font-bold cursor-pointer"
                >
                  Hapus
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="bg-gray-50 p-5 rounded-2xl border border-gray-200 space-y-4">
          <h4 className="font-bold text-gray-800 text-sm">Kelola Status Iuran Mahasiswa</h4>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={iuranPeriode}
              onChange={(e) => setIuranPeriode(e.target.value)}
              placeholder="Periode (mis: Kas November)"
              className="flex-1 px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
            />
            <input
              type="number"
              value={iuranNominal}
              onChange={(e) => setIuranNominal(e.target.value)}
              placeholder="Nominal"
              className="w-full sm:w-36 px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
            />
            <button
              type="button"
              onClick={handleGenerateIuran}
              className="bg-blue-700 hover:bg-blue-800 text-white font-bold px-4 py-2 rounded-xl text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Impor Tagihan Semua Mhs</span>
            </button>
          </div>

          <div className="space-y-2 max-h-80 overflow-y-auto">
            {iuranList.map((row) => (
              <div
                key={row.id}
                className="p-2.5 bg-white border border-gray-200 rounded-xl flex items-center justify-between text-xs"
              >
                <div>
                  <span className="font-bold text-gray-800">{row.nama}</span>
                  <span className="text-gray-400 ml-2">
                    • {row.periode} (Rp {Number(row.nominal).toLocaleString('id-ID')})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleToggleIuran(row)}
                    className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${
                      row.status === 'LUNAS'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-yellow-100 text-yellow-800'
                    }`}
                  >
                    {row.status}
                  </button>
                  <button
                    onClick={() => handleHapusIuran(row.id)}
                    className="text-red-600 font-bold px-2 py-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // VIEW: KELOLA PENGURUS KELAS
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
        onSubmit={handleTambahPengurus}
        className="bg-gray-50 p-5 rounded-2xl border border-gray-200 mb-6 flex flex-col sm:flex-row gap-3 items-end"
      >
        <div className="flex-1 w-full">
          <label className="block text-xs font-bold text-gray-700 mb-1">Jabatan</label>
          <input
            type="text"
            value={jabatanBaru}
            onChange={(e) => setJabatanBaru(e.target.value)}
            placeholder="mis: Ketua Kelas (KM) / Bendahara"
            className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
          />
        </div>
        <div className="flex-1 w-full">
          <label className="block text-xs font-bold text-gray-700 mb-1">Nama Mahasiswa</label>
          <input
            type="text"
            list="mhs-pengurus-list"
            value={namaPengurusBaru}
            onChange={(e) => setNamaPengurusBaru(e.target.value)}
            placeholder="Pilih dari daftar mahasiswa..."
            className="w-full px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-sm"
          />
          <datalist id="mhs-pengurus-list">
            {mahasiswaList.map((m) => (
              <option key={m.id} value={m.nama} />
            ))}
          </datalist>
        </div>
        <button
          type="submit"
          className="bg-blue-700 hover:bg-blue-800 text-white font-bold px-5 py-2 rounded-xl text-sm h-[38px] cursor-pointer"
        >
          + Tambah
        </button>
      </form>

      <div className="space-y-2.5">
        {pengurusList.map((p, idx) => (
          <div
            key={idx}
            className="p-3.5 bg-white border border-gray-200 rounded-xl flex items-center justify-between text-sm"
          >
            <div>
              <span className="text-xs font-bold text-blue-700 block">{p.jabatan}</span>
              <span className="font-bold text-gray-800">{p.nama}</span>
            </div>
            <button
              onClick={() => handleHapusPengurus(idx)}
              className="text-xs bg-red-100 text-red-700 font-bold px-3 py-1.5 rounded-lg hover:bg-red-200 cursor-pointer"
            >
              Hapus
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}