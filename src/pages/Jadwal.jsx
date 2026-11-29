import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { Calendar, Clock, MapPin, User, Copy, Check } from 'lucide-react';

const URUTAN_HARI = { Senin: 1, Selasa: 2, Rabu: 3, Kamis: 4, Jumat: 5, Sabtu: 6 };

export default function Jadwal() {
  const [daftarSemester, setDaftarSemester] = useState([1, 2, 3]);
  const [selectedSmt, setSelectedSmt] = useState(3);
  const [jadwalList, setJadwalList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  const fetchJadwal = async () => {
    const [{ data: settingData }, { data: jadwalData }] = await Promise.all([
      supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
      supabase.from('jadwal_kuliah').select('*'),
    ]);

    if (settingData?.data) {
      const list = settingData.data.list || [1, 2, 3];
      const aktif = settingData.data.aktif || list[list.length - 1];
      setDaftarSemester(list);
      setSelectedSmt((prev) => (list.includes(prev) ? prev : aktif));
    }

    if (jadwalData) setJadwalList(jadwalData);
    setLoading(false);
  };

  useEffect(() => {
    fetchJadwal();

    const setupChannel = () =>
      supabase
        .channel(`public-jadwal-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'jadwal_kuliah' }, fetchJadwal)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'pengaturan' }, fetchJadwal)
        .subscribe();

    let channel = setupChannel();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchJadwal();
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

  const jadwalFiltered = jadwalList
    .filter((item) => Number(item.semester) === Number(selectedSmt))
    .sort((a, b) => {
      const diffHari = (URUTAN_HARI[a.hari] || 99) - (URUTAN_HARI[b.hari] || 99);
      if (diffHari !== 0) return diffHari;
      return (a.jam || '').localeCompare(b.jam || '');
    });

  const groupedByHari = jadwalFiltered.reduce((acc, item) => {
    if (!acc[item.hari]) acc[item.hari] = [];
    acc[item.hari].push(item);
    return acc;
  }, {});

  const handleCopyWhatsApp = () => {
    if (Object.keys(groupedByHari).length === 0) return;

    const lines = [`*JADWAL PERKULIAHAN SIFP013 - SEMESTER ${selectedSmt}*\n`];
    Object.entries(groupedByHari).forEach(([hari, items]) => {
      lines.push(`📅 *${hari.toUpperCase()}*`);
      items.forEach((it) => {
        lines.push(`• ${it.jam} | *${it.matkul}*`);
        lines.push(`  Ruang: ${it.ruang || '-'} (${it.dosen || '-'})`);
      });
      lines.push('');
    });

    navigator.clipboard.writeText(lines.join('\n').trim());
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-indigo-500 pl-3">
          Jadwal Perkuliahan
        </h2>

        <div className="flex flex-wrap items-center gap-2">
          {Object.keys(groupedByHari).length > 0 && (
            <button
              onClick={handleCopyWhatsApp}
              className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Tersalin!' : 'Salin Format WA'}</span>
            </button>
          )}

          <div className="flex gap-2 overflow-x-auto pb-1">
            {daftarSemester.map((smt) => (
              <button
                key={smt}
                onClick={() => setSelectedSmt(smt)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                  Number(selectedSmt) === Number(smt)
                    ? 'bg-indigo-700 text-white shadow-sm'
                    : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                }`}
              >
                Semester {smt}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="text-center py-10 text-gray-400 text-sm">Memuat jadwal kuliah...</div>
      ) : Object.keys(groupedByHari).length === 0 ? (
        <div className="p-8 bg-indigo-50 border-2 border-dashed border-indigo-200 rounded-xl text-center">
          <Calendar className="w-10 h-10 text-indigo-500 mx-auto mb-2" />
          <h4 className="font-bold text-indigo-900">Jadwal Semester {selectedSmt}</h4>
          <p className="text-indigo-700 text-sm mt-1">Jadwal belum dimasukkan oleh admin.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {Object.entries(groupedByHari).map(([hari, items]) => (
            <div
              key={hari}
              className="bg-white border border-gray-200 rounded-xl overflow-hidden shadow-sm"
            >
              <div className="bg-indigo-900 text-white font-bold px-4 py-2.5 text-sm tracking-wide">
                {hari}
              </div>
              <div className="divide-y divide-gray-100">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between hover:bg-gray-50 transition gap-3"
                  >
                    <div>
                      <h4 className="font-bold text-gray-800 text-base sm:text-lg">{item.matkul}</h4>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm text-gray-600 mt-1">
                        <span className="flex items-center gap-1">
                          <User className="w-3.5 h-3.5 text-indigo-600" />
                          {item.dosen || 'Belum ditentukan'}
                        </span>
                        <span className="flex items-center gap-1">
                          <MapPin className="w-3.5 h-3.5 text-indigo-600" />
                          Ruang: {item.ruang || '-'}
                        </span>
                      </div>
                    </div>
                    <div className="bg-indigo-100 text-indigo-800 px-3 py-1.5 rounded-lg font-bold text-xs sm:text-sm whitespace-nowrap w-fit flex items-center gap-1.5">
                      <Clock className="w-4 h-4" />
                      <span>{item.jam}</span>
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