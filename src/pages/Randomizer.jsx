import { useEffect, useState, useRef } from 'react';
import { supabase } from '../lib/supabase';
import html2pdf from 'html2pdf.js';
import { Dices, FileDown, Trash2, Loader2, Copy, Check } from 'lucide-react';

export default function Randomizer({ isAdmin, showAlert, showConfirm }) {
  const [historyList, setHistoryList] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [judulInput, setJudulInput] = useState('');
  const [jumlahKelompok, setJumlahKelompok] = useState(5);
  const [generating, setGenerating] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [copiedWa, setCopiedWa] = useState(false);

  const printAreaRef = useRef(null);

  const fetchHistory = async () => {
    const { data } = await supabase
      .from('riwayat_randomizer')
      .select('*')
      .order('created_at', { ascending: false });

    if (data) {
      setHistoryList(data);
      setSelectedId((prev) => {
        if (prev && data.some((d) => d.id === prev)) return prev;
        return data.length > 0 ? data[0].id : '';
      });
    }
  };

  useEffect(() => {
    fetchHistory();

    const setupChannel = () =>
      supabase
        .channel(`public-randomizer-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'riwayat_randomizer' }, fetchHistory)
        .subscribe();

    let channel = setupChannel();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchHistory();
        supabase.removeChannel(channel);
        channel = setupChannel();
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      supabase.removeChannel(channel);
    };
  }, []);

  const handleGenerate = async () => {
    const jml = parseInt(jumlahKelompok, 10);
    setGenerating(true);

    try {
      const { data: mhsData, error: mhsErr } = await supabase
        .from('mahasiswa')
        .select('nama, nim')
        .order('no', { ascending: true });

      if (mhsErr) throw mhsErr;
      if (!mhsData || mhsData.length === 0) {
        return showAlert('Data mahasiswa kosong. Tambahkan data mahasiswa terlebih dahulu.', 'error');
      }

      if (!jml || jml < 2 || jml > mhsData.length) {
        return showAlert(`Jumlah kelompok harus antara 2 sampai ${mhsData.length}!`, 'error');
      }

      const judulFinal = judulInput.trim() || `Pembagian ${jml} Kelompok`;

      const shuffled = [...mhsData];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }

      const groups = Array.from({ length: jml }, (_, i) => ({
        namaKelompok: `Kelompok ${i + 1}`,
        anggota: [],
      }));

      shuffled.forEach((mhs, idx) => {
        groups[idx % jml].anggota.push({
          nama: mhs.nama,
          nim: mhs.nim || '-',
        });
      });

      const { data: inserted, error: insertErr } = await supabase
        .from('riwayat_randomizer')
        .insert([{ judul: judulFinal, groups }])
        .select()
        .single();

      if (insertErr) throw insertErr;

      if (inserted) setSelectedId(inserted.id);
      setJudulInput('');
      showAlert('Kelompok berhasil diacak dan di-publish ke seluruh kelas!', 'sukses');
    } catch (err) {
      showAlert('Gagal mengacak kelompok: ' + err.message, 'error');
    } finally {
      setGenerating(false);
    }
  };

  const selectedData = historyList.find((h) => h.id === selectedId);

  const handleCopyWhatsApp = () => {
    if (!selectedData) return;

    const lines = [`*PEMBAGIAN KELOMPOK SIFP013*`, `📌 *${selectedData.judul}*\n`];
    (selectedData.groups || []).forEach((g) => {
      lines.push(`*${g.namaKelompok}*`);
      (g.anggota || []).forEach((m, idx) => {
        lines.push(`${idx + 1}. ${m.nama}`);
      });
      lines.push('');
    });

    navigator.clipboard.writeText(lines.join('\n').trim());
    setCopiedWa(true);
    setTimeout(() => setCopiedWa(false), 2500);
  };

  const handleDeleteHistory = () => {
    if (!selectedData) return;

    showConfirm(
      `Yakin ingin menghapus riwayat "${selectedData.judul}" secara permanen?`,
      async () => {
        const { error } = await supabase
          .from('riwayat_randomizer')
          .delete()
          .eq('id', selectedData.id);

        if (error) {
          return showAlert('Gagal menghapus riwayat: ' + error.message, 'error');
        }

        setHistoryList((prev) => {
          const next = prev.filter((item) => item.id !== selectedData.id);
          setSelectedId(next.length > 0 ? next[0].id : '');
          return next;
        });
        showAlert('Riwayat pembagian kelompok berhasil dihapus!', 'sukses');
      }
    );
  };

  const handleExportPDF = () => {
    if (!selectedData || !printAreaRef.current) return;
    setIsExporting(true);

    setTimeout(() => {
      const namaFile = `Daftar_Kelompok_${selectedData.judul.replace(/\s+/g, '_')}.pdf`;
      const opt = {
        margin: 0.5,
        filename: namaFile,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: { scale: 2, useCORS: true },
        jsPDF: { unit: 'in', format: 'letter', orientation: 'portrait' },
      };

      html2pdf()
        .set(opt)
        .from(printAreaRef.current)
        .save()
        .finally(() => setIsExporting(false));
    }, 100);
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 animate-fade-in">
      <h2 className="text-2xl font-bold text-gray-800 mb-6 border-l-4 border-purple-500 pl-3">
        Daftar Pembagian Kelompok
      </h2>

      {isAdmin && (
        <div className="bg-purple-50 p-4 rounded-xl border border-purple-200 mb-6 flex flex-col sm:flex-row gap-4 items-end">
          <div className="flex-1 w-full">
            <label className="block text-xs font-bold text-purple-900 mb-1">
              Judul / Mata Kuliah
            </label>
            <input
              type="text"
              value={judulInput}
              onChange={(e) => setJudulInput(e.target.value)}
              placeholder="Misal: Tugas Rekayasa Web"
              className="w-full px-3.5 py-2 bg-white border border-purple-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500 text-sm"
            />
          </div>
          <div className="w-full sm:w-44">
            <label className="block text-xs font-bold text-purple-900 mb-1">
              Jumlah Kelompok
            </label>
            <input
              type="number"
              min="2"
              max="15"
              value={jumlahKelompok}
              onChange={(e) => setJumlahKelompok(e.target.value)}
              className="w-full px-3.5 py-2 bg-white border border-purple-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500 font-bold text-sm"
            />
          </div>
          <button
            onClick={handleGenerate}
            disabled={generating}
            className="w-full sm:w-auto bg-purple-700 hover:bg-purple-800 text-white font-bold px-5 py-2 rounded-xl transition shadow-sm h-[38px] flex items-center justify-center gap-2 text-sm disabled:opacity-60 cursor-pointer"
          >
            {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Dices className="w-4 h-4" />}
            <span>Acak & Publish</span>
          </button>
        </div>
      )}

      {/* Dropdown Riwayat, Salin WA, Export PDF & Hapus */}
      <div className="mb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gray-50 p-3.5 rounded-xl border border-gray-200">
        <div className="flex items-center gap-3 w-full">
          <label className="font-bold text-gray-700 text-sm whitespace-nowrap">Riwayat Acak:</label>
          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            className="px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm focus:outline-none focus:border-purple-500 w-full max-w-md font-medium"
          >
            {historyList.length === 0 ? (
              <option value="">-- Menunggu Data --</option>
            ) : (
              historyList.map((item) => {
                const dateStr = item.created_at
                  ? new Date(item.created_at).toLocaleDateString('id-ID', {
                      day: 'numeric',
                      month: 'short',
                    })
                  : 'Baru saja';
                return (
                  <option key={item.id} value={item.id}>
                    {item.judul} ({dateStr})
                  </option>
                );
              })
            )}
          </select>
        </div>

        {selectedData && (
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <button
              onClick={handleCopyWhatsApp}
              className="flex-1 sm:flex-initial bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-3.5 py-2 rounded-xl transition shadow-sm flex items-center justify-center gap-1.5 text-sm whitespace-nowrap h-[38px] cursor-pointer"
            >
              {copiedWa ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copiedWa ? 'Tersalin!' : 'Salin WA'}</span>
            </button>

            {isAdmin && (
              <>
                <button
                  onClick={handleExportPDF}
                  className="flex-1 sm:flex-initial bg-blue-700 hover:bg-blue-800 text-white font-bold px-3.5 py-2 rounded-xl transition shadow-sm flex items-center justify-center gap-1.5 text-sm whitespace-nowrap h-[38px] cursor-pointer"
                >
                  <FileDown className="w-4 h-4" />
                  <span>PDF</span>
                </button>
                <button
                  onClick={handleDeleteHistory}
                  className="flex-1 sm:flex-initial bg-red-600 hover:bg-red-700 text-white font-bold px-3.5 py-2 rounded-xl transition shadow-sm flex items-center justify-center gap-1.5 text-sm whitespace-nowrap h-[38px] cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Hapus</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Area Render Hasil Kelompok */}
      <div ref={printAreaRef} className="bg-white p-4 border border-gray-100 rounded-xl min-h-[200px]">
        {isExporting && selectedData && (
          <div className="mb-6 text-center border-b-2 border-gray-200 pb-4">
            <h2 className="text-2xl font-extrabold text-gray-800 uppercase tracking-wide">
              Daftar Kelompok: {selectedData.judul}
            </h2>
            <p className="text-sm text-gray-500 mt-1">
              Kelas SIFP013 — Sistem Informasi Universitas Pamulang
            </p>
          </div>
        )}

        {!selectedData ? (
          <div className="text-center py-12 text-gray-400 border-2 border-dashed rounded-xl text-sm">
            Belum ada riwayat pembagian kelompok dari Admin.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {(selectedData.groups || []).map((groupObj, idx) => (
              <div
                key={idx}
                className="bg-white border border-gray-200 rounded-xl shadow-sm p-4 break-inside-avoid"
              >
                <h4 className="font-bold text-purple-900 border-b-2 border-purple-200 pb-2 mb-3 flex justify-between items-center text-sm">
                  <span>{groupObj.namaKelompok}</span>
                  <span className="text-xs bg-purple-100 text-purple-800 px-2.5 py-0.5 rounded-full font-bold">
                    {groupObj.anggota?.length || 0} Orang
                  </span>
                </h4>
                <ul className="space-y-1">
                  {(groupObj.anggota || []).map((m, mIdx) => (
                    <li
                      key={mIdx}
                      className="text-sm py-1.5 border-b last:border-0 border-gray-100 flex items-start gap-2 hover:bg-purple-50 transition px-1.5 rounded"
                    >
                      <span className="text-gray-400 text-xs mt-0.5 w-4">{mIdx + 1}.</span>
                      <span className="font-medium text-gray-800">{m.nama}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}