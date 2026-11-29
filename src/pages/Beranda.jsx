import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

export default function Beranda() {
  const [totalMhs, setTotalMhs] = useState(30);
  const [semesterAktif, setSemesterAktif] = useState(3);

  useEffect(() => {
    const fetchStats = async () => {
      const { count } = await supabase
        .from('mahasiswa')
        .select('*', { count: 'exact', head: true });
      if (count !== null) setTotalMhs(count);

      const { data } = await supabase
        .from('pengaturan')
        .select('data')
        .eq('id', 'semester_jadwal')
        .maybeSingle();
      if (data?.data?.aktif) setSemesterAktif(data.data.aktif);
    };
    fetchStats();
  }, []);

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden animate-fade-in">
      <div className="unpam-blue p-8 sm:p-12 text-center text-white">
        <h1 className="text-3xl sm:text-4xl font-bold mb-3">Selamat Datang di Portal Kelas</h1>
        <p className="text-base sm:text-lg text-blue-100 max-w-2xl mx-auto">
          Sistem Informasi Manajemen Kelas 03SIFP013 — Universitas Pamulang.
        </p>
      </div>
      <div className="p-6 sm:p-8 grid grid-cols-1 sm:grid-cols-3 gap-6 text-center">
        <div className="p-6 bg-gray-50 rounded-xl border border-gray-100">
          <div className="text-3xl font-extrabold unpam-text-blue mb-1">{totalMhs}</div>
          <div className="text-sm text-gray-500 font-medium">Mahasiswa Aktif</div>
        </div>
        <div className="p-6 bg-gray-50 rounded-xl border border-gray-100">
          <div className="text-3xl font-extrabold unpam-text-blue mb-1">Semester {semesterAktif}</div>
          <div className="text-sm text-gray-500 font-medium">Tahun Ajaran 2026</div>
        </div>
        <div className="p-6 bg-gray-50 rounded-xl border border-gray-100">
          <div className="text-3xl font-extrabold unpam-text-blue mb-1">Sistem Informasi</div>
          <div className="text-sm text-gray-500 font-medium">Program Studi</div>
        </div>
      </div>
    </div>
  );
}