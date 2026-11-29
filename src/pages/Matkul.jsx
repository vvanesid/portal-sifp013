import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { ArrowLeft, ExternalLink, BookOpen } from 'lucide-react';

export default function Matkul() {
  const [matkulList, setMatkulList] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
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
    const moduls = [...(selectedMatkul.modul || [])].sort((a, b) => Number(a.ke) - Number(b.ke));

    return (
      <div className="animate-fade-in">
        <button
          onClick={() => setSelectedId(null)}
          className="mb-5 text-sm text-blue-700 font-bold hover:underline flex items-center gap-1.5 bg-blue-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Daftar Mata Kuliah</span>
        </button>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
          <div className="p-6 border-b border-gray-200 bg-gray-50">
            <span className="text-xs font-bold bg-yellow-100 text-yellow-800 px-2.5 py-0.5 rounded">
              Semester {selectedMatkul.semester || 3}
            </span>
            <h2 className="text-xl font-bold text-gray-800 mt-2">{selectedMatkul.nama}</h2>
            <p className="text-sm text-gray-500 mt-1">
              Dosen: {selectedMatkul.dosen || 'Belum ditentukan'}
            </p>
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
                      Topik / Modul Materi
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {moduls.length === 0 ? (
                    <tr>
                      <td colSpan="2" className="px-6 py-8 text-center text-sm text-gray-500">
                        Belum ada modul diunggah.
                      </td>
                    </tr>
                  ) : (
                    moduls.map((m, idx) => (
                      <tr key={idx} className="hover:bg-gray-50 transition">
                        <td className="px-6 py-4 whitespace-nowrap text-sm font-bold text-gray-700">
                          Pert. {m.ke}
                        </td>
                        <td className="px-6 py-4 text-sm text-gray-800 flex flex-col sm:flex-row justify-between sm:items-center gap-2">
                          <span>{m.judul}</span>
                          {m.link ? (
                            <a
                              href={m.link}
                              target="_blank"
                              rel="noreferrer"
                              className="bg-blue-100 text-blue-800 px-3 py-1.5 rounded-lg text-xs font-bold hover:bg-blue-200 transition whitespace-nowrap inline-flex items-center gap-1.5 w-fit"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>Buka Materi</span>
                            </a>
                          ) : (
                            <span className="bg-gray-100 text-gray-400 px-3 py-1.5 rounded-lg text-xs whitespace-nowrap w-fit">
                              Tidak ada file
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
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
        Info Perkuliahan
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
                {grouped[smt].map((item) => (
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
                      <span className="text-xs text-gray-400 flex items-center gap-1">
                        <BookOpen className="w-3.5 h-3.5" />
                        {(item.modul || []).length} Modul
                      </span>
                      <span className="inline-block bg-blue-100 text-blue-800 text-xs px-2.5 py-1 rounded-lg font-bold">
                        Buka Modul ➔
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}