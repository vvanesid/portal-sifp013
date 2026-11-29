import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { CheckSquare, Square, ExternalLink, Clock, BookOpen } from 'lucide-react';

export default function Tugas({ userEmail }) {
  const [daftarSemester, setDaftarSemester] = useState([1, 2, 3]);
  const [selectedSmt, setSelectedSmt] = useState(3);
  const [tugasList, setTugasList] = useState([]);
  const [doneIds, setDoneIds] = useState(() =>
    JSON.parse(localStorage.getItem(`tugas_done_${userEmail}`) || '[]')
  );
  const [loading, setLoading] = useState(true);

  const fetchTugas = async () => {
    const [{ data: setRes }, { data: tugasRes }] = await Promise.all([
      supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
      supabase.from('tugas_kuliah').select('*').order('deadline', { ascending: true }),
    ]);

    if (setRes?.data) {
      const list = setRes.data.list || [1, 2, 3];
      const aktif = setRes.data.aktif || list[list.length - 1];
      setDaftarSemester(list);
      setSelectedSmt((prev) => (list.includes(prev) ? prev : aktif));
    }

    if (tugasRes) setTugasList(tugasRes);
    setLoading(false);
  };

  useEffect(() => {
    fetchTugas();

    const setupChannel = () =>
      supabase
        .channel(`public-tugas-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'tugas_kuliah' }, fetchTugas)
        .subscribe();

    let channel = setupChannel();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchTugas();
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

  const toggleDone = (id) => {
    const next = doneIds.includes(id) ? doneIds.filter((x) => x !== id) : [...doneIds, id];
    setDoneIds(next);
    localStorage.setItem(`tugas_done_${userEmail}`, JSON.stringify(next));
  };

  const filtered = tugasList.filter((t) => Number(t.semester) === Number(selectedSmt));

  const getCountdown = (deadlineStr) => {
    const now = new Date();
    const target = new Date(deadlineStr);
    const diffDays = Math.ceil((target - now) / (1000 * 60 * 60 * 24));
    if (diffDays < 0) return { label: 'Terlewat', cls: 'bg-red-100 text-red-700' };
    if (diffDays === 0) return { label: 'Hari Ini!', cls: 'bg-amber-100 text-amber-800' };
    if (diffDays === 1) return { label: 'Besok', cls: 'bg-orange-100 text-orange-800' };
    return { label: `H-${diffDays}`, cls: 'bg-blue-100 text-blue-800' };
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-orange-500 pl-3">
            Tracker Tugas & Deadline
          </h2>
          <p className="text-xs text-gray-500 mt-1 pl-4">
            Centang tugas yang sudah kamu kumpulkan (tersimpan otomatis di perangkatmu).
          </p>
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1">
          {daftarSemester.map((smt) => (
            <button
              key={smt}
              onClick={() => setSelectedSmt(smt)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                Number(selectedSmt) === Number(smt)
                  ? 'bg-orange-600 text-white shadow-sm'
                  : 'bg-orange-50 text-orange-700 hover:bg-orange-100'
              }`}
            >
              Semester {smt}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-gray-400 text-center py-8">Memuat daftar tugas...</p>
      ) : filtered.length === 0 ? (
        <div className="p-8 bg-gray-50 border-2 border-dashed border-gray-200 rounded-xl text-center">
          <BookOpen className="w-9 h-9 text-gray-400 mx-auto mb-2" />
          <p className="font-bold text-gray-700 text-sm">Belum ada tugas di Semester {selectedSmt}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((item) => {
            const isDone = doneIds.includes(item.id);
            const countdown = getCountdown(item.deadline);
            const deadlineFormatted = new Date(item.deadline).toLocaleDateString('id-ID', {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            });

            return (
              <div
                key={item.id}
                className={`p-4 rounded-xl border transition flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                  isDone
                    ? 'bg-gray-50/80 border-gray-200 opacity-75'
                    : 'bg-white border-gray-200 hover:border-orange-300 shadow-sm'
                }`}
              >
                <div className="flex items-start gap-3.5">
                  <button
                    onClick={() => toggleDone(item.id)}
                    className="mt-0.5 text-orange-600 hover:scale-110 transition cursor-pointer shrink-0"
                    title={isDone ? 'Tandai belum selesai' : 'Tandai selesai'}
                  >
                    {isDone ? (
                      <CheckSquare className="w-6 h-6 text-emerald-600" />
                    ) : (
                      <Square className="w-6 h-6 text-gray-400" />
                    )}
                  </button>

                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-extrabold text-orange-700 bg-orange-50 px-2 py-0.5 rounded">
                        {item.matkul}
                      </span>
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                          isDone ? 'bg-emerald-100 text-emerald-800' : countdown.cls
                        }`}
                      >
                        {isDone ? 'Selesai' : countdown.label}
                      </span>
                    </div>
                    <h4
                      className={`font-bold text-base mt-1 ${
                        isDone ? 'line-through text-gray-400' : 'text-gray-800'
                      }`}
                    >
                      {item.judul}
                    </h4>
                    {item.deskripsi && (
                      <p className="text-xs text-gray-500 mt-1 whitespace-pre-line">
                        {item.deskripsi}
                      </p>
                    )}
                    <p className="text-xs text-gray-500 mt-2 flex items-center gap-1 font-medium">
                      <Clock className="w-3.5 h-3.5 text-gray-400" />
                      <span>Batas Kumpul: {deadlineFormatted}</span>
                    </p>
                  </div>
                </div>

                {item.link_kumpul && (
                  <a
                    href={item.link_kumpul}
                    target="_blank"
                    rel="noreferrer"
                    className="bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold px-3.5 py-2 rounded-xl inline-flex items-center justify-center gap-1.5 whitespace-nowrap w-fit transition"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Kumpul Tugas</span>
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}