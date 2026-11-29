import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { ArrowLeft, ExternalLink, BookOpen, FileText, GraduationCap } from 'lucide-react';

const TIPE_TABS = ['Semua', 'Materi', 'Rangkuman', 'Soal UTS/UAS'];

function getTipeBadge(tipe) {
  switch (tipe) {
    case 'Rangkuman':
      return {
        cls: 'bg-amber-100 text-amber-800 border-amber-200',
        icon: <FileText className="w-3 h-3" />,
      };
    case 'Soal UTS/UAS':
      return {
        cls: 'bg-purple-100 text-purple-800 border-purple-200',
        icon: <GraduationCap className="w-3 h-3" />,
      };
    default:
      return {
        cls: 'bg-blue-50 text-blue-800 border-blue-200',
        icon: <BookOpen className="w-3 h-3" />,
      };
  }
}

export default function Matkul() {
  const [matkulList, setMatkulList] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [selectedTipe, setSelectedTipe] = useState('Semua');
  const [loading, setLoading] = useState(true);

  const fetchMatkul = async () => {
    const { data } = await supabase.from('matkul').select('*');
    if (data) setMatkulList(data);
    setLoading(false);
  };

  useEffect(() => {
    fetchMatkul();

    const setupChannel = () =>
      supabase
        .channel(`public-matkul-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'matkul' }, () => fetchMatkul())
        .subscribe();

    let channel = setupChannel();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchMatkul();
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

  const selectedMatkul = matkulList.find((m) => m.id === selectedId);

  if (selectedMatkul) {
    const allModuls = [...(selectedMatkul.modul || [])].sort(
      (a, b) => Number(a.ke) - Number(b.ke)
    );
    const filteredModuls = allModuls.filter((m) => {
      const tipe = m.tipe || 'Materi';
      return selectedTipe === 'Semua' || tipe === selectedTipe;
    });

    return (
      <div className="animate-fade-in">
        <button
          onClick={() => {
            setSelectedId(null);
            setSelectedTipe('Semua');
          }}
          className="mb-5 text-sm text-blue-700 font-bold hover:underline flex items-center gap-1.5 bg-blue-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Daftar Mata Kuliah</span>
        </button>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
          <div className="p-6 border-b border-gray-200 bg-gray-50 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <span className="text-xs font-bold bg-yellow-100 text-yellow-800 px-2.5 py-0.5 rounded">
                Semester {selectedMatkul.semester || 3}
              </span>
              <h2 className="text-xl font-bold text-gray-800 mt-2">{selectedMatkul.nama}</h2>
              <p className="text-sm text-gray-500 mt-1">
                Dosen: {selectedMatkul.dosen || 'Belum ditentukan'}
              </p>
            </div>

            {/* Filter Bank Materi, Rangkuman & Arsip Soal */}
            <div className="flex flex-wrap gap-1.5">
              {TIPE_TABS.map((tab) => {
                const count =
                  tab === 'Semua'
                    ? allModuls.length
                    : allModuls.filter((m) => (m.tipe || 'Materi') === tab).length;
                const active = selectedTipe === tab;
                return (
                  <button
                    key={tab}
                    onClick={() => setSelectedTipe(tab)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer ${
                      active
                        ? 'bg-blue-900 text-white shadow-sm'
                        : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-100'
                    }`}
                  >
                    <span>{tab}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[10px] ${
                        active ? 'bg-white/20 text-white' : 'bg-gray-100 text-gray-600'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-6">
            <div className="overflow-x-auto border rounded-xl border-gray-200">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-bold text-gray-700 uppercase w-32">
                      Pertemuan
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                      Bank Materi & Arsip Soal
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {filteredModuls.length === 0 ? (
                    <tr>
                      <td colSpan="2" className="px-6 py-8 text-center text-sm text-gray-500">
                        Belum ada item untuk kategori ini.
                      </td>
                    </tr>
                  ) : (
                    filteredModuls.map((m, idx) => {
                      const tipeLabel = m.tipe || 'Materi';
                      const badge = getTipeBadge(tipeLabel);
                      return (
                        <tr key={idx} className="hover:bg-gray-50 transition">
                          <td className="px-6 py-4 whitespace-nowrap text-sm font-bold text-gray-700">
                            {tipeLabel === 'Soal UTS/UAS' && Number(m.ke) === 0
                              ? 'Arsip Ujian'
                              : `Pert. ${m.ke}`}
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-800 flex flex-col sm:flex-row justify-between sm:items-center gap-2">
                            <div className="space-y-1">
                              <span
                                className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border ${badge.cls}`}
                              >
                                {badge.icon}
                                <span>{tipeLabel}</span>
                              </span>
                              <div className="font-medium text-gray-800">{m.judul}</div>
                            </div>

                            {m.link ? (
                              <a
                                href={m.link}
                                target="_blank"
                                rel="noreferrer"
                                className="bg-blue-100 text-blue-800 px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-blue-200 transition whitespace-nowrap inline-flex items-center gap-1.5 w-fit shrink-0"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Buka File</span>
                              </a>
                            ) : (
                              <span className="bg-gray-100 text-gray-400 px-3 py-1.5 rounded-lg text-xs whitespace-nowrap w-fit shrink-0">
                                Tidak ada file
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Kelompokkan matkul per semester
  const grouped = matkulList.reduce((acc, item) => {
    const smt = item.semester || 'Lainnya';
    if (!acc[smt]) acc[smt] = [];
    acc[smt].push(item);
    return acc;
  }, {});

  const sortedSemesters = Object.keys(grouped).sort((a, b) => {
    if (a === 'Lainnya') return 1;
    if (b === 'Lainnya') return -1;
    return Number(a) - Number(b);
  });

  return (
    <div className="animate-fade-in">
      <h2 className="text-2xl font-bold text-gray-800 mb-6 border-l-4 border-yellow-400 pl-3">
        Info Perkuliahan & Bank Materi
      </h2>

      {loading ? (
        <p className="text-sm text-gray-500">Memuat daftar mata kuliah...</p>
      ) : matkulList.length === 0 ? (
        <div className="bg-white p-8 rounded-2xl border border-gray-200 text-center text-gray-500 text-sm">
          Belum ada mata kuliah yang ditambahkan oleh admin.
        </div>
      ) : (
        <div className="space-y-8">
          {sortedSemesters.map((smt) => (
            <div key={smt}>
              <h3 className="font-bold text-lg text-gray-800 border-b-2 border-yellow-400 pb-1.5 inline-block mb-4">
                {smt === 'Lainnya' ? 'Semester Lainnya' : `Semester ${smt}`}
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {grouped[smt].map((item) => {
                  const moduls = item.modul || [];
                  const arsipCount = moduls.filter((m) => m.tipe === 'Soal UTS/UAS').length;
                  return (
                    <div
                      key={item.id}
                      onClick={() => setSelectedId(item.id)}
                      className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 hover:shadow-md hover:border-yellow-500 transition cursor-pointer group flex flex-col justify-between"
                    >
                      <div>
                        <h4 className="font-bold text-lg text-gray-800 group-hover:text-yellow-600 transition">
                          {item.nama}
                        </h4>
                        <p className="text-sm text-gray-500 mt-1.5 mb-4">
                          Dosen: {item.dosen || 'Belum ditentukan'}
                        </p>
                      </div>
                      <div className="flex items-center justify-between pt-3 border-t border-gray-100">
                        <div className="flex items-center gap-2 text-xs text-gray-400">
                          <span className="flex items-center gap-1">
                            <BookOpen className="w-3.5 h-3.5" />
                            {moduls.length} File
                          </span>
                          {arsipCount > 0 && (
                            <span className="bg-purple-50 text-purple-700 font-bold px-2 py-0.5 rounded">
                              {arsipCount} Arsip Soal
                            </span>
                          )}
                        </div>
                        <span className="inline-block bg-blue-100 text-blue-800 text-xs px-2.5 py-1 rounded-lg font-bold">
                          Buka Bank Materi ➔
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}