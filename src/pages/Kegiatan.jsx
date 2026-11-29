import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  ArrowLeft,
  Tent,
  Wallet,
  Utensils,
  Users,
  MapPin,
  Calendar,
  Search,
  X,
} from 'lucide-react';

const MAKRAB_INFO_CACHE_KEY = 'makrab_info_cache';
const MAKRAB_STATUS_CACHE_KEY = 'makrab_status_cache';

const DEFAULT_MAKRAB_INFO = {
  waktu: 'Sabtu - Minggu, (Jadwal Menyesuaikan)',
  lokasi: 'Kawasan Wisata / Vila',
  status: 'On Progress',
};

function normalizeStatus(status) {
  if (!status) return null;
  if (status === 'Sedang Aktif') return 'On Progress';
  if (status === 'Akan Datang') return 'Coming Soon';
  if (status === 'Dibatalkan') return 'Cancelled';
  return status;
}

function getBadgeStyle(status) {
  switch (status) {
    case 'On Progress':
      return 'bg-blue-100 text-blue-800';
    case 'Coming Soon':
      return 'bg-yellow-100 text-yellow-800';
    case 'Selesai':
      return 'bg-emerald-100 text-emerald-800';
    case 'Cancelled':
      return 'bg-red-100 text-red-700';
    default:
      return 'bg-gray-100 text-gray-600';
  }
}

function getInitialMakrabInfo() {
  try {
    const cachedInfo = JSON.parse(localStorage.getItem(MAKRAB_INFO_CACHE_KEY) || 'null');
    const cachedStatus = localStorage.getItem(MAKRAB_STATUS_CACHE_KEY);
    const resolvedStatus = normalizeStatus(cachedStatus || cachedInfo?.status);

    if (cachedInfo || resolvedStatus) {
      return {
        waktu: cachedInfo?.waktu || DEFAULT_MAKRAB_INFO.waktu,
        lokasi: cachedInfo?.lokasi || DEFAULT_MAKRAB_INFO.lokasi,
        status: resolvedStatus,
      };
    }
  } catch {
    // Abaikan jika storage tidak tersedia
  }

  return {
    waktu: DEFAULT_MAKRAB_INFO.waktu,
    lokasi: DEFAULT_MAKRAB_INFO.lokasi,
    status: null,
  };
}

export default function Kegiatan() {
  const [view, setView] = useState('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('Semua');
  const [loading, setLoading] = useState(true);

  const [kegiatanList, setKegiatanList] = useState([]);
  const [makrabList, setMakrabList] = useState([]);
  const [konsumsiList, setKonsumsiList] = useState([]);
  const [koordinatorList, setKoordinatorList] = useState([]);
  const [makrabInfo, setMakrabInfo] = useState(getInitialMakrabInfo);

  // Granular fetchers per tabel
  const fetchKegiatanOnly = async () => {
    const { data } = await supabase
      .from('kegiatan')
      .select('*')
      .order('created_at', { ascending: false });
    if (data) setKegiatanList(data);
  };

  const fetchMakrabOnly = async () => {
    const { data } = await supabase.from('makrab').select('*').order('nama', { ascending: true });
    if (data) setMakrabList(data);
  };

  const fetchKonsumsiOnly = async () => {
    const { data } = await supabase
      .from('konsumsi_makrab')
      .select('*')
      .order('created_at', { ascending: true });
    if (data) setKonsumsiList(data);
  };

  const fetchKoordinatorOnly = async () => {
    const { data } = await supabase.from('koordinator_makrab').select('*');
    if (data) setKoordinatorList(data);
  };

  const fetchMakrabInfoOnly = async () => {
    const { data } = await supabase
      .from('pengaturan')
      .select('data')
      .eq('id', 'makrab_info')
      .maybeSingle();

    const nextInfo = data?.data
      ? {
          waktu: data.data.waktu || DEFAULT_MAKRAB_INFO.waktu,
          lokasi: data.data.lokasi || DEFAULT_MAKRAB_INFO.lokasi,
          status: normalizeStatus(data.data.status) || DEFAULT_MAKRAB_INFO.status,
        }
      : DEFAULT_MAKRAB_INFO;

    setMakrabInfo(nextInfo);
    try {
      localStorage.setItem(MAKRAB_INFO_CACHE_KEY, JSON.stringify(nextInfo));
      localStorage.setItem(MAKRAB_STATUS_CACHE_KEY, nextInfo.status);
    } catch {
      // Abaikan jika storage penuh
    }
  };

  const fetchAllKegiatan = async () => {
    await Promise.all([
      fetchKegiatanOnly(),
      fetchMakrabOnly(),
      fetchKonsumsiOnly(),
      fetchKoordinatorOnly(),
      fetchMakrabInfoOnly(),
    ]);
    setLoading(false);
  };

  useEffect(() => {
    fetchAllKegiatan();

    const setupChannel = () =>
      supabase
        .channel(`public-kegiatan-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'kegiatan' }, fetchKegiatanOnly)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'makrab' }, fetchMakrabOnly)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'konsumsi_makrab' }, fetchKonsumsiOnly)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'koordinator_makrab' }, fetchKoordinatorOnly)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'pengaturan', filter: 'id=eq.makrab_info' },
          fetchMakrabInfoOnly
        )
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
    const headerStatusText = (makrabInfo.status || DEFAULT_MAKRAB_INFO.status).toUpperCase();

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
              MAIN EVENT SIFP013 • {headerStatusText}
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

  // LOGIKA PENCARIAN & FILTER STATUS
  const makrabNormStatus = normalizeStatus(makrabInfo.status);
  const query = searchQuery.trim().toLowerCase();

  const isMakrabMatchSearch =
    !query ||
    'malam keakraban (makrab)'.includes(query) ||
    'pusat informasi pembayaran, konsumsi, koordinator, dan jadwal kegiatan.'.includes(query);

  const searchedKegiatan = kegiatanList.filter((item) => {
    if (!query) return true;
    const nama = (item.nama || '').toLowerCase();
    const desk = (item.deskripsi || '').toLowerCase();
    return nama.includes(query) || desk.includes(query);
  });

  const onProgressList = searchedKegiatan.filter(
    (k) => (normalizeStatus(k.status) || 'On Progress') === 'On Progress'
  );
  const comingSoonList = searchedKegiatan.filter(
    (k) => normalizeStatus(k.status) === 'Coming Soon'
  );
  const selesaiList = searchedKegiatan.filter((k) => normalizeStatus(k.status) === 'Selesai');
  const cancelledList = searchedKegiatan.filter((k) => normalizeStatus(k.status) === 'Cancelled');

  const filterTabs = [
    { id: 'Semua', label: 'Semua', count: (makrabNormStatus ? 1 : 0) + kegiatanList.length },
    {
      id: 'On Progress',
      label: 'On Progress',
      count:
        (makrabNormStatus === 'On Progress' ? 1 : 0) +
        kegiatanList.filter((k) => (normalizeStatus(k.status) || 'On Progress') === 'On Progress')
          .length,
    },
    {
      id: 'Coming Soon',
      label: 'Coming Soon',
      count:
        (makrabNormStatus === 'Coming Soon' ? 1 : 0) +
        kegiatanList.filter((k) => normalizeStatus(k.status) === 'Coming Soon').length,
    },
    {
      id: 'Selesai',
      label: 'Selesai',
      count:
        (makrabNormStatus === 'Selesai' ? 1 : 0) +
        kegiatanList.filter((k) => normalizeStatus(k.status) === 'Selesai').length,
    },
    {
      id: 'Cancelled',
      label: 'Cancelled',
      count:
        (makrabNormStatus === 'Cancelled' ? 1 : 0) +
        kegiatanList.filter((k) => normalizeStatus(k.status) === 'Cancelled').length,
    },
  ];

  const hasOnProgressItems =
    (isMakrabMatchSearch && makrabNormStatus === 'On Progress') || onProgressList.length > 0;
  const hasComingSoonItems =
    (isMakrabMatchSearch && makrabNormStatus === 'Coming Soon') || comingSoonList.length > 0;
  const hasSelesaiItems =
    (isMakrabMatchSearch && makrabNormStatus === 'Selesai') || selesaiList.length > 0;
  const hasCancelledItems =
    (isMakrabMatchSearch && makrabNormStatus === 'Cancelled') || cancelledList.length > 0;

  const showOnProgressSection =
    (statusFilter === 'Semua' || statusFilter === 'On Progress') &&
    (!query || hasOnProgressItems);
  const showComingSoonSection =
    (statusFilter === 'Semua' || statusFilter === 'Coming Soon') &&
    (!query || hasComingSoonItems);
  const showSelesaiSection =
    (statusFilter === 'Selesai' || (statusFilter === 'Semua' && hasSelesaiItems)) &&
    (!query || hasSelesaiItems);
  const showCancelledSection =
    (statusFilter === 'Semua' || statusFilter === 'Cancelled') &&
    (!query || hasCancelledItems);

  const hasAnySearchResult =
    (showOnProgressSection && hasOnProgressItems) ||
    (showComingSoonSection && hasComingSoonItems) ||
    (showSelesaiSection && hasSelesaiItems) ||
    (showCancelledSection && hasCancelledItems);

  const renderMakrabCard = () => {
    const isCancelled = makrabNormStatus === 'Cancelled';
    return (
      <div
        key="main-event-makrab"
        onClick={() => setView('makrab-menu')}
        className={`bg-white p-6 rounded-2xl shadow-sm border transition cursor-pointer group ${
          isCancelled
            ? 'border-red-100 opacity-75 hover:opacity-100'
            : 'border-gray-200 hover:shadow-md hover:border-blue-500'
        }`}
      >
        <div className="flex justify-between items-start mb-4">
          <div className="p-2.5 bg-blue-50 rounded-xl text-blue-700 group-hover:scale-110 transition">
            <Tent className="w-7 h-7" />
          </div>
          <span
            className={`inline-block ${getBadgeStyle(
              makrabNormStatus
            )} text-xs px-2.5 py-1 rounded-lg font-bold`}
          >
            {makrabNormStatus}
          </span>
        </div>
        <h3
          className={`font-bold text-lg ${
            isCancelled ? 'line-through text-gray-400' : 'text-gray-800'
          }`}
        >
          Malam Keakraban (Makrab)
        </h3>
        <p className="text-sm text-gray-500 mt-2">
          Pusat informasi pembayaran, konsumsi, koordinator, dan jadwal kegiatan.
        </p>
      </div>
    );
  };

  const renderKegiatanCard = (item) => {
    const statusLabel = normalizeStatus(item.status) || 'On Progress';
    const isCancelled = statusLabel === 'Cancelled';

    return (
      <div
        key={item.id}
        className={`bg-white p-6 rounded-2xl shadow-sm border transition ${
          isCancelled ? 'border-red-100 opacity-75' : 'border-gray-200'
        }`}
      >
        <div className="flex justify-between items-start mb-4">
          <span className="text-3xl">{item.ikon || '📌'}</span>
          <span
            className={`inline-block ${getBadgeStyle(
              statusLabel
            )} text-xs px-2.5 py-1 rounded-lg font-bold`}
          >
            {statusLabel}
          </span>
        </div>
        <h3
          className={`font-bold text-lg ${
            isCancelled ? 'line-through text-gray-400' : 'text-gray-800'
          }`}
        >
          {item.nama}
        </h3>
        <p className="text-sm text-gray-500 mt-2">{item.deskripsi}</p>
      </div>
    );
  };

  // VIEW UTAMA: DAFTAR KEGIATAN PER KATEGORI
  return (
    <div className="space-y-6 animate-fade-in">
      <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-yellow-400 pl-3">
        Daftar Kegiatan Kelas
      </h2>

      {/* BAR PENCARIAN & FILTER STATUS */}
      <div className="bg-white p-4 rounded-2xl shadow-sm border border-gray-200 space-y-3.5">
        <div className="relative">
          <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari nama kegiatan atau keterangan acara..."
            className="w-full pl-10 pr-9 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              aria-label="Hapus pencarian"
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1">
          {filterTabs.map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
                  active
                    ? 'bg-blue-900 text-white shadow-sm'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] ${
                    active ? 'bg-white/20 text-white' : 'bg-white text-gray-700'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {loading && !makrabNormStatus ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="bg-white p-6 rounded-2xl border border-gray-200 space-y-4 animate-pulse"
            >
              <div className="flex justify-between items-start">
                <div className="w-11 h-11 rounded-xl bg-gray-200" />
                <div className="w-24 h-6 rounded-lg bg-gray-200" />
              </div>
              <div className="w-3/4 h-5 rounded bg-gray-200" />
              <div className="w-full h-10 rounded bg-gray-100" />
            </div>
          ))}
        </div>
      ) : query && !hasAnySearchResult ? (
        <div className="bg-white p-10 rounded-2xl border border-dashed border-gray-300 text-center">
          <p className="font-bold text-gray-700 text-sm">
            Tidak ada kegiatan yang cocok dengan "{searchQuery}"
          </p>
          <p className="text-xs text-gray-500 mt-1">
            Coba gunakan kata kunci lain atau atur ulang filter status.
          </p>
          <button
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('Semua');
            }}
            className="mt-4 bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold text-xs px-4 py-2 rounded-xl transition cursor-pointer"
          >
            Reset Pencarian & Filter
          </button>
        </div>
      ) : (
        <div className="space-y-8">
          {/* KATEGORI 1: ON PROGRESS */}
          {showOnProgressSection && (
            <section>
              <div className="flex items-center gap-2 mb-4">
                <span className="w-2.5 h-2.5 rounded-full bg-blue-600 animate-pulse" />
                <h3 className="font-bold text-lg text-gray-800">On Progress</h3>
              </div>
              {!hasOnProgressItems ? (
                <p className="text-sm text-gray-400 bg-white p-5 rounded-2xl border border-dashed border-gray-200">
                  Belum ada kegiatan yang sedang berlangsung saat ini.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {isMakrabMatchSearch && makrabNormStatus === 'On Progress' && renderMakrabCard()}
                  {onProgressList.map(renderKegiatanCard)}
                </div>
              )}
            </section>
          )}

          {/* KATEGORI 2: COMING SOON */}
          {showComingSoonSection && (
            <section>
              <div className="flex items-center gap-2 mb-4">
                <span className="w-2.5 h-2.5 rounded-full bg-yellow-500" />
                <h3 className="font-bold text-lg text-gray-800">Coming Soon</h3>
              </div>
              {!hasComingSoonItems ? (
                <p className="text-sm text-gray-400 bg-white p-5 rounded-2xl border border-dashed border-gray-200">
                  Belum ada agenda kegiatan yang akan datang.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {isMakrabMatchSearch && makrabNormStatus === 'Coming Soon' && renderMakrabCard()}
                  {comingSoonList.map(renderKegiatanCard)}
                </div>
              )}
            </section>
          )}

          {/* KATEGORI 3: SELESAI */}
          {showSelesaiSection && (
            <section>
              <div className="flex items-center gap-2 mb-4">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" />
                <h3 className="font-bold text-lg text-gray-800">Selesai</h3>
              </div>
              {!hasSelesaiItems ? (
                <p className="text-sm text-gray-400 bg-white p-5 rounded-2xl border border-dashed border-gray-200">
                  Belum ada kegiatan yang selesai.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {isMakrabMatchSearch && makrabNormStatus === 'Selesai' && renderMakrabCard()}
                  {selesaiList.map(renderKegiatanCard)}
                </div>
              )}
            </section>
          )}

          {/* KATEGORI 4: CANCELLED */}
          {showCancelledSection && (
            <section>
              <div className="flex items-center gap-2 mb-4">
                <span className="w-2.5 h-2.5 rounded-full bg-red-600" />
                <h3 className="font-bold text-lg text-gray-800">Cancelled</h3>
              </div>
              {!hasCancelledItems ? (
                <p className="text-sm text-gray-400 bg-white p-5 rounded-2xl border border-dashed border-gray-200">
                  Tidak ada kegiatan yang dibatalkan.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {isMakrabMatchSearch && makrabNormStatus === 'Cancelled' && renderMakrabCard()}
                  {cancelledList.map(renderKegiatanCard)}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}