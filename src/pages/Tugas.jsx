import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  CheckSquare,
  Square,
  ExternalLink,
  Clock,
  BookOpen,
  Tag,
  Cloud,
  CloudOff,
} from 'lucide-react';

const KATEGORI_TABS = ['Semua', 'MENTARI', 'Mandiri', 'Kelompok'];
const LABEL_FILTERS = ['Semua', 'Project', 'Tulis', 'Digital/Online', 'MENTARI'];

function getKategoriBadge(kategori) {
  switch (kategori) {
    case 'MENTARI':
      return 'bg-blue-100 text-blue-800';
    case 'Mandiri':
      return 'bg-purple-100 text-purple-800';
    case 'Kelompok':
      return 'bg-teal-100 text-teal-800';
    default:
      return 'bg-gray-100 text-gray-700';
  }
}

function getLabelBadge(label) {
  switch (label) {
    case 'Project':
      return 'bg-indigo-100 text-indigo-800';
    case 'Tulis':
      return 'bg-amber-100 text-amber-800';
    case 'Digital/Online':
      return 'bg-cyan-100 text-cyan-800';
    case 'MENTARI':
      return 'bg-orange-100 text-orange-800';
    default:
      return 'bg-gray-100 text-gray-700';
  }
}

export default function Tugas({ userEmail, userId, requireLogin }) {
  const [daftarSemester, setDaftarSemester] = useState([1, 2, 3]);
  const [selectedSmt, setSelectedSmt] = useState(3);
  const [selectedKategori, setSelectedKategori] = useState('Semua');
  const [selectedLabel, setSelectedLabel] = useState('Semua');
  const [tugasList, setTugasList] = useState([]);
  const [syncStatus, setSyncStatus] = useState(userId ? 'syncing' : 'local');

  const storageKey = userEmail ? `tugas_done_${userEmail}` : 'tugas_done_guest';
  const [doneIds, setDoneIds] = useState(() =>
    JSON.parse(localStorage.getItem(storageKey) || '[]')
  );
  const [loading, setLoading] = useState(true);

  const fetchTugasAndSync = async () => {
    const localSnapshot = JSON.parse(localStorage.getItem(storageKey) || '[]');
    setDoneIds(localSnapshot);

    const [{ data: setRes }, { data: tugasRes }, cloudDoneRes] = await Promise.all([
      supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
      supabase.from('tugas_kuliah').select('*').order('deadline', { ascending: true }),
      userId
        ? supabase.from('tugas_mahasiswa').select('done_ids').eq('user_id', userId).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    if (setRes?.data) {
      const list = setRes.data.list || [1, 2, 3];
      const aktif = setRes.data.aktif || list[list.length - 1];
      setDaftarSemester(list);
      setSelectedSmt((prev) => (list.includes(prev) ? prev : aktif));
    }

    if (tugasRes) setTugasList(tugasRes);

    if (userId) {
      const cloudIds = Array.isArray(cloudDoneRes?.data?.done_ids)
        ? cloudDoneRes.data.done_ids
        : null;

      if (cloudIds && cloudIds.length > 0) {
        setDoneIds(cloudIds);
        localStorage.setItem(storageKey, JSON.stringify(cloudIds));
        setSyncStatus('synced');
      } else if (localSnapshot.length > 0) {
        // Migrasi otomatis checklist lama dari perangkat ke cloud Supabase
        await supabase.from('tugas_mahasiswa').upsert({
          user_id: userId,
          user_email: userEmail,
          done_ids: localSnapshot,
          updated_at: new Date().toISOString(),
        });
        setSyncStatus('synced');
      } else {
        setSyncStatus('synced');
      }
    } else {
      setSyncStatus('local');
    }

    setLoading(false);
  };

  useEffect(() => {
    fetchTugasAndSync();

    let channel = supabase
      .channel(`public-tugas-${Date.now()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tugas_kuliah' }, fetchTugasAndSync)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pengaturan' }, fetchTugasAndSync);

    if (userId) {
      channel = channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tugas_mahasiswa', filter: `user_id=eq.${userId}` },
        fetchTugasAndSync
      );
    }

    channel.subscribe();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchTugasAndSync();
        supabase.removeChannel(channel);
        channel = setupChannel();
      }
    };

    const setupChannel = () => {
      let ch = supabase
        .channel(`public-tugas-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'tugas_kuliah' }, fetchTugasAndSync)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'pengaturan' }, fetchTugasAndSync);
      if (userId) {
        ch = ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'tugas_mahasiswa', filter: `user_id=eq.${userId}` },
          fetchTugasAndSync
        );
      }
      return ch.subscribe();
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      supabase.removeChannel(channel);
    };
  }, [userId, storageKey]);

  const toggleDone = async (id) => {
    const next = doneIds.includes(id) ? doneIds.filter((x) => x !== id) : [...doneIds, id];
    setDoneIds(next);
    localStorage.setItem(storageKey, JSON.stringify(next));
    window.dispatchEvent(new Event('tugas-status-changed'));

    if (!userId) return;

    setSyncStatus('syncing');
    const { error } = await supabase.from('tugas_mahasiswa').upsert({
      user_id: userId,
      user_email: userEmail,
      done_ids: next,
      updated_at: new Date().toISOString(),
    });
    setSyncStatus(error ? 'local' : 'synced');
  };

  const bySemester = tugasList.filter((t) => Number(t.semester) === Number(selectedSmt));

  const filtered = bySemester.filter((t) => {
    const kat = (t.kategori || 'MENTARI').toLowerCase();
    const lbl = (t.label || 'Digital/Online').toLowerCase();
    const matchKat = selectedKategori === 'Semua' || kat === selectedKategori.toLowerCase();
    const matchLbl = selectedLabel === 'Semua' || lbl === selectedLabel.toLowerCase();
    return matchKat && matchLbl;
  });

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
      {/* Header & Pilih Semester */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-orange-500 pl-3">
              Tracker Tugas & Deadline
            </h2>
            {userId ? (
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                  syncStatus === 'syncing'
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-orange-50 text-orange-800 border border-orange-200'
                }`}
              >
                <Cloud className="w-3 h-3" />
                <span>{syncStatus === 'syncing' ? 'Menyimpan...' : 'Tersinkron ke Cloud'}</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => requireLogin?.('tugas')}
                className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-gray-100 hover:bg-blue-50 text-gray-700 hover:text-blue-800 border border-gray-200 cursor-pointer"
              >
                <CloudOff className="w-3 h-3" />
                <span>Simpan Lokal • Login untuk Cloud Sync</span>
              </button>
            )}
          </div>
          <p className="text-xs text-gray-500 mt-1 pl-4">
            Centang tugas yang sudah dikumpulkan agar badge notifikasi otomatis ter-update.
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

      {/* Filter Kategori & Label Bentuk Tugas */}
      <div className="bg-gray-50 p-3.5 rounded-2xl border border-gray-200 mb-6 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-gray-500 mr-1">Kategori:</span>
          {KATEGORI_TABS.map((kat) => {
            const count =
              kat === 'Semua'
                ? bySemester.length
                : bySemester.filter(
                    (t) => (t.kategori || 'MENTARI').toLowerCase() === kat.toLowerCase()
                  ).length;
            const active = selectedKategori === kat;

            return (
              <button
                key={kat}
                onClick={() => setSelectedKategori(kat)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer ${
                  active
                    ? 'bg-blue-900 text-white shadow-sm'
                    : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-100'
                }`}
              >
                <span>{kat}</span>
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

        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-gray-200">
          <span className="text-xs font-bold text-gray-500 mr-1 inline-flex items-center gap-1">
            <Tag className="w-3.5 h-3.5" />
            <span>Bentuk:</span>
          </span>
          {LABEL_FILTERS.map((lbl) => {
            const active = selectedLabel === lbl;
            return (
              <button
                key={lbl}
                onClick={() => setSelectedLabel(lbl)}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                  active
                    ? 'bg-indigo-700 text-white shadow-sm'
                    : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-100'
                }`}
              >
                {lbl}
              </button>
            );
          })}
        </div>
      </div>

      {/* Daftar Tugas */}
      {loading ? (
        <p className="text-sm text-gray-400 text-center py-8">Memuat daftar tugas...</p>
      ) : filtered.length === 0 ? (
        <div className="p-8 bg-gray-50 border-2 border-dashed border-gray-200 rounded-xl text-center">
          <BookOpen className="w-9 h-9 text-gray-400 mx-auto mb-2" />
          <p className="font-bold text-gray-700 text-sm">
            Tidak ada tugas untuk filter ini di Semester {selectedSmt}
          </p>
          {(selectedKategori !== 'Semua' || selectedLabel !== 'Semua') && (
            <button
              onClick={() => {
                setSelectedKategori('Semua');
                setSelectedLabel('Semua');
              }}
              className="mt-3 text-xs font-bold text-orange-700 bg-orange-100 hover:bg-orange-200 px-3.5 py-1.5 rounded-xl transition cursor-pointer"
            >
              Tampilkan Semua Tugas
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((item) => {
            const isDone = doneIds.includes(item.id);
            const countdown = getCountdown(item.deadline);
            const kategori = item.kategori || 'MENTARI';
            const label = item.label || 'Digital/Online';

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
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-extrabold text-orange-700 bg-orange-50 px-2 py-0.5 rounded">
                        {item.matkul}
                      </span>
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${getKategoriBadge(
                          kategori
                        )}`}
                      >
                        {kategori}
                      </span>
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${getLabelBadge(
                          label
                        )}`}
                      >
                        {label}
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
                      className={`font-bold text-base mt-1.5 ${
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