import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { ArrowLeft, Tent, Wallet, Utensils, Users, MapPin, Calendar } from 'lucide-react';

export default function Kegiatan() {
  const [view, setView] = useState('list'); // 'list' | 'makrab-menu' | 'pembayaran' | 'konsumsi' | 'koordinator' | 'lokasi'
  const [kegiatanList, setKegiatanList] = useState([]);
  const [makrabList, setMakrabList] = useState([]);
  const [konsumsiList, setKonsumsiList] = useState([]);
  const [koordinatorList, setKoordinatorList] = useState([]);
  const [makrabInfo, setMakrabInfo] = useState({
    waktu: 'Sabtu - Minggu, (Jadwal Menyesuaikan)',
    lokasi: 'Kawasan Wisata / Vila',
  });

  const fetchAllKegiatan = async () => {
    const [kegRes, makrabRes, konsRes, koordRes, infoRes] = await Promise.all([
      supabase.from('kegiatan').select('*'),
      supabase.from('makrab').select('*').order('nama', { ascending: true }),
      supabase.from('konsumsi_makrab').select('*').order('created_at', { ascending: true }),
      supabase.from('koordinator_makrab').select('*'),
      supabase.from('pengaturan').select('data').eq('id', 'makrab_info').maybeSingle(),
    ]);

    if (kegRes.data) setKegiatanList(kegRes.data);
    if (makrabRes.data) setMakrabList(makrabRes.data);
    if (konsRes.data) setKonsumsiList(konsRes.data);
    if (koordRes.data) setKoordinatorList(koordRes.data);
    if (infoRes.data?.data) setMakrabInfo(infoRes.data.data);
  };

  useEffect(() => {
    fetchAllKegiatan();

    const setupChannel = () =>
      supabase
        .channel(`public-kegiatan-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'kegiatan' }, () => fetchAllKegiatan())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'makrab' }, () => fetchAllKegiatan())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'konsumsi_makrab' }, () => fetchAllKegiatan())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'koordinator_makrab' }, () => fetchAllKegiatan())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'pengaturan' }, () => fetchAllKegiatan())
        .subscribe();

    let channel = setupChannel();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchAllKegiatan();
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

  // Hitung total dana terkumpul otomatis
  const totalDana = makrabList.reduce((sum, item) => {
    if (item.status === 'LUNAS') return sum + 200000;
    if (item.status === 'DP 50%') return sum + 100000;
    return sum;
  }, 0);

  // SUB-VIEW: PEMBAYARAN
  if (view === 'pembayaran') {
    return (
      <div className="animate-fade-in">
        <button
          onClick={() => setView('makrab-menu')}
          className="mb-5 text-sm text-blue-700 font-bold hover:underline flex items-center gap-1.5 bg-blue-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Menu Makrab</span>
        </button>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden p-6">
          <h2 className="text-xl font-bold text-gray-800 mb-4 border-l-4 border-blue-500 pl-3">
            Laporan Status Pembayaran Peserta
          </h2>
          <div className="overflow-x-auto border rounded-xl border-gray-200">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-bold text-gray-700 uppercase w-16">
                    No
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                    Nama Peserta
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {makrabList.length === 0 ? (
                  <tr>
                    <td colSpan="3" className="px-6 py-8 text-center text-sm text-gray-400">
                      Belum ada data peserta makrab.
                    </td>
                  </tr>
                ) : (
                  makrabList.map((item, idx) => (
                    <tr key={item.id} className="hover:bg-blue-50 transition">
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                        {idx + 1}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                        {item.nama}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {item.status === 'LUNAS' ? (
                          <span className="px-2.5 py-0.5 inline-flex text-xs font-bold rounded-full bg-green-100 text-green-800">
                            LUNAS
                          </span>
                        ) : item.status === 'DP 50%' ? (
                          <span className="px-2.5 py-0.5 inline-flex text-xs font-bold rounded-full bg-yellow-100 text-yellow-800">
                            DP 50%
                          </span>
                        ) : (
                          <span className="text-gray-400 text-sm">-</span>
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
    );
  }

  // SUB-VIEW: KONSUMSI
  if (view === 'konsumsi') {
    return (
      <div className="animate-fade-in">
        <button
          onClick={() => setView('makrab-menu')}
          className="mb-5 text-sm text-blue-700 font-bold hover:underline flex items-center gap-1.5 bg-blue-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Menu Makrab</span>
        </button>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6">
          <h2 className="text-xl font-bold text-gray-800 mb-4 border-l-4 border-yellow-500 pl-3">
            Daftar Menu & Konsumsi
          </h2>
          {konsumsiList.length === 0 ? (
            <p className="text-sm text-gray-400">Belum ada daftar menu konsumsi.</p>
          ) : (
            <ul className="space-y-3 text-sm text-gray-700">
              {konsumsiList.map((item) => (
                <li
                  key={item.id}
                  className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 flex justify-between items-center"
                >
                  <span className="font-bold text-gray-800">🍔 {item.namaMenu}</span>
                  <span className="text-xs text-gray-500 font-medium bg-white px-2.5 py-1 rounded border">
                    {item.divisi}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  }

  // SUB-VIEW: KOORDINATOR
  if (view === 'koordinator') {
    return (
      <div className="animate-fade-in">
        <button
          onClick={() => setView('makrab-menu')}
          className="mb-5 text-sm text-blue-700 font-bold hover:underline flex items-center gap-1.5 bg-blue-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Menu Makrab</span>
        </button>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6">
          <h2 className="text-xl font-bold text-gray-800 mb-4 border-l-4 border-purple-500 pl-3">
            Daftar Panitia & Koordinator
          </h2>
          {koordinatorList.length === 0 ? (
            <p className="text-sm text-gray-400">Belum ada data panitia yang ditambahkan.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {koordinatorList.map((item) => (
                <div key={item.id} className="p-4 bg-gray-50 rounded-xl border border-gray-200">
                  <h4 className="font-bold text-gray-800 text-sm">{item.posisi}</h4>
                  <p className="text-sm text-blue-700 font-semibold mt-1">{item.nama}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // SUB-VIEW: LOKASI & WAKTU
  if (view === 'lokasi') {
    return (
      <div className="animate-fade-in">
        <button
          onClick={() => setView('makrab-menu')}
          className="mb-5 text-sm text-blue-700 font-bold hover:underline flex items-center gap-1.5 bg-blue-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Menu Makrab</span>
        </button>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6 space-y-4">
          <h2 className="text-xl font-bold text-gray-800 mb-4 border-l-4 border-green-500 pl-3">
            Waktu & Tempat Kegiatan
          </h2>
          <div className="p-4 bg-gray-50 rounded-xl border border-gray-200">
            <h4 className="font-bold text-gray-800 text-sm flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-green-600" />
              <span>Waktu Pelaksanaan</span>
            </h4>
            <p className="text-sm text-gray-600 mt-1.5">{makrabInfo.waktu}</p>
          </div>
          <div className="p-4 bg-gray-50 rounded-xl border border-gray-200">
            <h4 className="font-bold text-gray-800 text-sm flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-red-600" />
              <span>Lokasi Kegiatan</span>
            </h4>
            <p className="text-sm text-gray-600 mt-1.5">{makrabInfo.lokasi}</p>
          </div>
        </div>
      </div>
    );
  }

  // VIEW MENU UTAMA MAKRAB
  if (view === 'makrab-menu') {
    return (
      <div className="animate-fade-in">
        <button
          onClick={() => setView('list')}
          className="mb-5 text-sm text-blue-700 font-bold hover:underline flex items-center gap-1.5 bg-blue-50 px-3.5 py-2 rounded-xl w-fit cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Daftar Kegiatan</span>
        </button>

        <div className="unpam-blue rounded-2xl p-6 text-white mb-6 shadow-md flex flex-col sm:flex-row justify-between items-center gap-4">
          <div>
            <span className="unpam-yellow text-xs px-2.5 py-1 rounded font-bold">
              EVENT UTAMA SIFP013
            </span>
            <h2 className="text-2xl font-bold mt-2">Malam Keakraban Angkatan</h2>
            <p className="text-blue-200 text-sm mt-1">
              Pilih menu di bawah untuk melihat rincian informasi kegiatan.
            </p>
          </div>
          <div className="bg-blue-950 p-4 rounded-xl border border-blue-800 text-center min-w-[190px]">
            <span className="text-xs text-blue-300 block">Total Dana Terkumpul</span>
            <span className="text-xl font-extrabold text-yellow-400">
              Rp {totalDana.toLocaleString('id-ID')}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <button
            onClick={() => setView('pembayaran')}
            className="p-5 bg-white border border-gray-200 rounded-2xl shadow-sm hover:shadow-md hover:border-blue-500 text-left transition group cursor-pointer"
          >
            <Wallet className="w-8 h-8 text-blue-600 mb-3 group-hover:scale-110 transition" />
            <h4 className="font-bold text-gray-800 text-base">Data Pembayaran</h4>
            <p className="text-xs text-gray-500 mt-1">
              Cek status lunas & cicilan DP 50% peserta
            </p>
          </button>

          <button
            onClick={() => setView('konsumsi')}
            className="p-5 bg-white border border-gray-200 rounded-2xl shadow-sm hover:shadow-md hover:border-yellow-500 text-left transition group cursor-pointer"
          >
            <Utensils className="w-8 h-8 text-yellow-600 mb-3 group-hover:scale-110 transition" />
            <h4 className="font-bold text-gray-800 text-base">Konsumsi & Logistik</h4>
            <p className="text-xs text-gray-500 mt-1">
              Daftar menu makanan & perlengkapan acara
            </p>
          </button>

          <button
            onClick={() => setView('koordinator')}
            className="p-5 bg-white border border-gray-200 rounded-2xl shadow-sm hover:shadow-md hover:border-purple-500 text-left transition group cursor-pointer"
          >
            <Users className="w-8 h-8 text-purple-600 mb-3 group-hover:scale-110 transition" />
            <h4 className="font-bold text-gray-800 text-base">Koordinator & Panitia</h4>
            <p className="text-xs text-gray-500 mt-1">
              Daftar penanggung jawab divisi kegiatan
            </p>
          </button>

          <button
            onClick={() => setView('lokasi')}
            className="p-5 bg-white border border-gray-200 rounded-2xl shadow-sm hover:shadow-md hover:border-green-500 text-left transition group cursor-pointer"
          >
            <MapPin className="w-8 h-8 text-green-600 mb-3 group-hover:scale-110 transition" />
            <h4 className="font-bold text-gray-800 text-base">Lokasi & Waktu</h4>
            <p className="text-xs text-gray-500 mt-1">
              Informasi tempat pelaksanaan dan jadwal
            </p>
          </button>
        </div>
      </div>
    );
  }

  // VIEW UTAMA: DAFTAR KEGIATAN KELAS
  return (
    <div className="animate-fade-in">
      <h2 className="text-2xl font-bold text-gray-800 mb-6 border-l-4 border-yellow-400 pl-3">
        Daftar Kegiatan Kelas
      </h2>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {/* Card Event Utama (Makrab) */}
        <div
          onClick={() => setView('makrab-menu')}
          className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 hover:shadow-md hover:border-blue-500 transition cursor-pointer group"
        >
          <div className="flex justify-between items-start mb-4">
            <div className="p-2.5 bg-blue-50 rounded-xl text-blue-700 group-hover:scale-110 transition">
              <Tent className="w-7 h-7" />
            </div>
            <span className="inline-block bg-blue-100 text-blue-800 text-xs px-2.5 py-1 rounded-lg font-bold">
              Event Utama SIFP013
            </span>
          </div>
          <h3 className="font-bold text-lg text-gray-800">Malam Keakraban (Makrab)</h3>
          <p className="text-sm text-gray-500 mt-2">
            Pusat informasi pembayaran, konsumsi, koordinator, dan jadwal kegiatan.
          </p>
        </div>

        {/* Kegiatan Tambahan dari Supabase */}
        {kegiatanList.map((item) => {
          const statusLabel = item.status === 'Sedang Aktif' ? 'On Progress' : item.status;
          let badgeClass = 'bg-gray-100 text-gray-600';
          if (statusLabel === 'On Progress') badgeClass = 'bg-blue-100 text-blue-800';
          if (statusLabel === 'Akan Datang') badgeClass = 'bg-yellow-100 text-yellow-800';
          if (statusLabel === 'Selesai') badgeClass = 'bg-emerald-100 text-emerald-800';
          if (statusLabel === 'Dibatalkan') badgeClass = 'bg-red-100 text-red-700';

          return (
            <div
              key={item.id}
              className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 transition"
            >
              <div className="flex justify-between items-start mb-4">
                <span className="text-3xl">{item.ikon || '📌'}</span>
                <span className={`inline-block ${badgeClass} text-xs px-2.5 py-1 rounded-lg font-bold`}>
                  {statusLabel}
                </span>
              </div>
              <h3
                className={`font-bold text-lg ${
                  statusLabel === 'Dibatalkan' ? 'line-through text-gray-400' : 'text-gray-800'
                }`}
              >
                {item.nama}
              </h3>
              <p className="text-sm text-gray-500 mt-2">{item.deskripsi}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}