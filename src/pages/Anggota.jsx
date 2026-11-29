import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { Users, Award, Search, MessageCircle } from 'lucide-react';

function formatWaLink(noHp) {
  if (!noHp || noHp === '-') return null;
  let cleaned = noHp.replace(/\D/g, '');
  if (!cleaned) return null;
  if (cleaned.startsWith('0')) cleaned = '62' + cleaned.slice(1);
  else if (!cleaned.startsWith('62')) cleaned = '62' + cleaned;
  return `https://wa.me/${cleaned}`;
}

function getInitials(name) {
  if (!name) return 'SI';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export default function Anggota() {
  const [mahasiswaList, setMahasiswaList] = useState([]);
  const [pengurusList, setPengurusList] = useState([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const fetchAnggota = async () => {
    const [{ data: mhsData }, { data: setPengurus }] = await Promise.all([
      supabase.from('mahasiswa').select('*').order('no', { ascending: true }),
      supabase.from('pengaturan').select('data').eq('id', 'pengurus_kelas').maybeSingle(),
    ]);

    if (mhsData) setMahasiswaList(mhsData);
    if (setPengurus?.data?.items) setPengurusList(setPengurus.data.items);
    setLoading(false);
  };

  useEffect(() => {
    fetchAnggota();

    const setupChannel = () =>
      supabase
        .channel(`public-anggota-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mahasiswa' }, fetchAnggota)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'pengaturan' }, fetchAnggota)
        .subscribe();

    let channel = setupChannel();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchAnggota();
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

  const filteredMhs = mahasiswaList.filter((m) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      (m.nama || '').toLowerCase().includes(q) ||
      (m.nim || '').toLowerCase().includes(q) ||
      (m.nickname || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Struktur Pengurus Kelas */}
      {pengurusList.length > 0 && (
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
          <h2 className="text-xl font-bold text-gray-800 border-l-4 border-blue-600 pl-3 mb-4 flex items-center gap-2">
            <Award className="w-5 h-5 text-blue-600" />
            <span>Struktur Pengurus Kelas SIFP013</span>
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {pengurusList.map((p, idx) => (
              <div
                key={idx}
                className="p-4 rounded-xl bg-blue-50/70 border border-blue-100 flex flex-col justify-between"
              >
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-blue-700">
                  {p.jabatan}
                </span>
                <p className="font-bold text-gray-900 text-sm mt-1">{p.nama}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Direktori Mahasiswa */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
          <div>
            <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-yellow-400 pl-3 flex items-center gap-2">
              <Users className="w-6 h-6 text-blue-800" />
              <span>Direktori Mahasiswa SIFP013</span>
            </h2>
            <p className="text-xs text-gray-500 mt-1 pl-4">
              Total {mahasiswaList.length} mahasiswa terdaftar
            </p>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nama, nickname, atau NIM..."
              className="w-full pl-9 pr-3.5 py-2 bg-gray-50 border border-gray-200 rounded-xl text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        {loading ? (
          <p className="text-sm text-gray-400 text-center py-8">Memuat data mahasiswa...</p>
        ) : (
          <div className="overflow-x-auto border rounded-xl border-gray-200">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase w-14">
                    No
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                    NIM
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                    Nama Lengkap
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-bold text-gray-700 uppercase">
                    Kontak WA
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {filteredMhs.map((m) => {
                  const waUrl = formatWaLink(m.noHp);
                  const jabatanPengurus = pengurusList.find(
                    (p) => p.nama?.trim().toLowerCase() === m.nama?.trim().toLowerCase()
                  );

                  return (
                    <tr key={m.id} className="hover:bg-blue-50/40 transition">
                      <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-500">{m.no}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-xs font-mono text-gray-600">
                        {m.nim}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-sm font-bold text-gray-900">
                        <div className="flex items-center gap-2.5">
                          {m.avatar_url ? (
                            <img
                              src={m.avatar_url}
                              alt={m.nama}
                              className="w-8 h-8 rounded-full object-cover border border-gray-200 shrink-0 bg-white"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-900 text-xs font-extrabold flex items-center justify-center shrink-0">
                              {getInitials(m.nickname || m.nama)}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{m.nama}</span>
                            {m.nickname && (
                              <span className="text-[11px] bg-gray-100 text-gray-700 px-2 py-0.5 rounded-full font-semibold">
                                @{m.nickname}
                              </span>
                            )}
                            {jabatanPengurus && (
                              <span className="text-[10px] bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full font-extrabold">
                                {jabatanPengurus.jabatan}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-right">
                        {waUrl ? (
                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-bold bg-emerald-100 hover:bg-emerald-200 text-emerald-800 px-3 py-1.5 rounded-lg transition"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>Chat WA</span>
                          </a>
                        ) : (
                          <span className="text-xs text-gray-400">-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}