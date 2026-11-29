import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { Wallet, ArrowUpCircle, ArrowDownCircle } from 'lucide-react';

export default function KasKelas() {
  const [tab, setTab] = useState('mutasi'); // 'mutasi' | 'iuran'
  const [transaksiList, setTransaksiList] = useState([]);
  const [iuranList, setIuranList] = useState([]);
  const [loading, setLoading] = useState(true);

  const fetchKas = async () => {
    const [{ data: trxData }, { data: iuranData }] = await Promise.all([
      supabase.from('kas_transaksi').select('*').order('tanggal', { ascending: false }),
      supabase.from('kas_iuran').select('*').order('nama', { ascending: true }),
    ]);

    if (trxData) setTransaksiList(trxData);
    if (iuranData) setIuranList(iuranData);
    setLoading(false);
  };

  useEffect(() => {
    fetchKas();

    const setupChannel = () =>
      supabase
        .channel(`public-kas-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'kas_transaksi' }, fetchKas)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'kas_iuran' }, fetchKas)
        .subscribe();

    let channel = setupChannel();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchKas();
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

  const totalMasuk = transaksiList
    .filter((t) => t.tipe === 'masuk')
    .reduce((sum, t) => sum + Number(t.nominal), 0);
  const totalKeluar = transaksiList
    .filter((t) => t.tipe === 'keluar')
    .reduce((sum, t) => sum + Number(t.nominal), 0);
  const saldoAkhir = totalMasuk - totalKeluar;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-emerald-500 pl-3 mb-6">
          Transparansi Kas Kelas SIFP013
        </h2>

        {/* Kartu Ringkasan Saldo */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
          <div className="p-4 rounded-2xl bg-emerald-900 text-white shadow-sm">
            <span className="text-xs text-emerald-200 flex items-center gap-1.5">
              <Wallet className="w-4 h-4" />
              Saldo Kas Saat Ini
            </span>
            <p className="text-2xl font-extrabold text-yellow-300 mt-1">
              Rp {saldoAkhir.toLocaleString('id-ID')}
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-100">
            <span className="text-xs text-emerald-700 font-bold flex items-center gap-1.5">
              <ArrowUpCircle className="w-4 h-4" />
              Total Pemasukan
            </span>
            <p className="text-xl font-extrabold text-emerald-900 mt-1">
              Rp {totalMasuk.toLocaleString('id-ID')}
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-red-50 border border-red-100">
            <span className="text-xs text-red-700 font-bold flex items-center gap-1.5">
              <ArrowDownCircle className="w-4 h-4" />
              Total Pengeluaran
            </span>
            <p className="text-xl font-extrabold text-red-900 mt-1">
              Rp {totalKeluar.toLocaleString('id-ID')}
            </p>
          </div>
        </div>

        {/* Switch Tab */}
        <div className="flex gap-2 mb-5">
          <button
            onClick={() => setTab('mutasi')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              tab === 'mutasi'
                ? 'bg-emerald-700 text-white'
                : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}
          >
            Riwayat Mutasi Kas ({transaksiList.length})
          </button>
          <button
            onClick={() => setTab('iuran')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              tab === 'iuran'
                ? 'bg-emerald-700 text-white'
                : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}
          >
            Status Iuran Anggota ({iuranList.length})
          </button>
        </div>

        {loading ? (
          <p className="text-sm text-gray-400 text-center py-8">Memuat laporan kas...</p>
        ) : tab === 'mutasi' ? (
          <div className="overflow-x-auto border rounded-xl border-gray-200">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                    Tanggal
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                    Keterangan
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-bold text-gray-700 uppercase">
                    Nominal
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {transaksiList.length === 0 ? (
                  <tr>
                    <td colSpan="3" className="px-6 py-8 text-center text-sm text-gray-400">
                      Belum ada catatan transaksi kas.
                    </td>
                  </tr>
                ) : (
                  transaksiList.map((trx) => (
                    <tr key={trx.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 whitespace-nowrap text-xs text-gray-500">
                        {new Date(trx.tanggal).toLocaleDateString('id-ID', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </td>
                      <td className="px-4 py-3 text-sm font-medium text-gray-800">
                        {trx.keterangan}
                      </td>
                      <td
                        className={`px-4 py-3 whitespace-nowrap text-right text-sm font-bold ${
                          trx.tipe === 'masuk' ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {trx.tipe === 'masuk' ? '+' : '-'} Rp{' '}
                        {Number(trx.nominal).toLocaleString('id-ID')}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto border rounded-xl border-gray-200">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                    Nama Mahasiswa
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-bold text-gray-700 uppercase">
                    Keterangan / Periode
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-bold text-gray-700 uppercase">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {iuranList.length === 0 ? (
                  <tr>
                    <td colSpan="3" className="px-6 py-8 text-center text-sm text-gray-400">
                      Belum ada data tagihan iuran kas.
                    </td>
                  </tr>
                ) : (
                  iuranList.map((row) => (
                    <tr key={row.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 whitespace-nowrap text-sm font-bold text-gray-800">
                        {row.nama}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-xs text-gray-600">
                        {row.periode} (Rp {Number(row.nominal).toLocaleString('id-ID')})
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-right">
                        {row.status === 'LUNAS' ? (
                          <span className="px-2.5 py-0.5 text-xs font-bold rounded-full bg-emerald-100 text-emerald-800">
                            LUNAS
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 text-xs font-bold rounded-full bg-red-100 text-red-700">
                            BELUM
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}