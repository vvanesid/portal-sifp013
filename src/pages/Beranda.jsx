import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  Calendar,
  Clock,
  MapPin,
  User,
  Megaphone,
  Tent,
  Users,
  ExternalLink,
  Dices,
  ShieldCheck,
  ArrowRight,
  Edit3,
  Check,
  X,
  CheckSquare,
  Wallet,
  MessageSquare,
  ArrowBigUp,
  Flame,
  LogIn,
} from 'lucide-react';

const NAMA_HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

function parseEndMinutes(jamStr) {
  if (!jamStr || !jamStr.includes('-')) return null;
  const endPart = jamStr.split('-')[1]?.trim();
  if (!endPart) return null;
  const match = endPart.match(/(\d{1,2})[:.](\d{2})/);
  if (!match) return null;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

function normalizeStatus(status) {
  if (status === 'Sedang Aktif') return 'On Progress';
  if (status === 'Akan Datang') return 'Coming Soon';
  if (status === 'Dibatalkan') return 'Cancelled';
  return status || 'On Progress';
}

function getDeadlineBadge(deadlineStr) {
  const now = new Date();
  const target = new Date(deadlineStr);
  const diffDays = Math.ceil((target - now) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) return { text: 'Terlewat', cls: 'bg-red-100 text-red-700' };
  if (diffDays === 0) return { text: 'Hari Ini', cls: 'bg-amber-100 text-amber-800' };
  if (diffDays === 1) return { text: 'Besok', cls: 'bg-orange-100 text-orange-800' };
  return { text: `H-${diffDays}`, cls: 'bg-blue-100 text-blue-800' };
}

export default function Beranda({ userEmail, isAdmin, setActiveTab, onOpenThread }) {
  const isGuest = !userEmail;
  const [loading, setLoading] = useState(true);
  const [profilMhs, setProfilMhs] = useState(null);
  const [totalMahasiswa, setTotalMahasiswa] = useState(0);
  const [aktifSmt, setAktifSmt] = useState(3);
  const [jadwalList, setJadwalList] = useState([]);
  const [onProgressKegiatan, setOnProgressKegiatan] = useState([]);
  const [makrabStats, setMakrabStats] = useState({ total: 0, lunas: 0, dp: 0 });
  const [makrabStatus, setMakrabStatus] = useState('On Progress');
  const [latestRandom, setLatestRandom] = useState(null);
  const [upcomingTugas, setUpcomingTugas] = useState([]);
  const [saldoKas, setSaldoKas] = useState(0);

  // State Forum Live
  const [threadTerbaru, setThreadTerbaru] = useState([]);
  const [threadPopuler, setThreadPopuler] = useState([]);
  const [commentCounts, setCommentCounts] = useState({});

  // State Papan Pengumuman
  const [pengumuman, setPengumuman] = useState({
    judul: 'Info Perkuliahan SIFP013',
    isi: 'Belum ada pengumuman terbaru. Pantau terus jadwal kuliah dan modul materi di portal.',
    updatedAt: null,
  });
  const [isEditingInfo, setIsEditingInfo] = useState(false);
  const [editJudul, setEditJudul] = useState('');
  const [editIsi, setEditIsi] = useState('');
  const [savingInfo, setSavingInfo] = useState(false);

  const fetchDashboard = async () => {
    const [
      mhsRes,
      setSmtRes,
      setInfoRes,
      setMakrabRes,
      jadwalRes,
      kegRes,
      makrabRes,
      randRes,
      tugasRes,
      kasRes,
      forumRes,
      commentRes,
    ] = await Promise.all([
      supabase.from('mahasiswa').select('id, nim, nama, email'),
      supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
      supabase.from('pengaturan').select('data').eq('id', 'pengumuman_kelas').maybeSingle(),
      supabase.from('pengaturan').select('data').eq('id', 'makrab_info').maybeSingle(),
      supabase.from('jadwal_kuliah').select('*'),
      supabase.from('kegiatan').select('*').order('created_at', { ascending: false }),
      supabase.from('makrab').select('status'),
      supabase
        .from('riwayat_randomizer')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(1),
      supabase.from('tugas_kuliah').select('*').order('deadline', { ascending: true }),
      isGuest
        ? Promise.resolve({ data: null })
        : supabase.from('kas_transaksi').select('tipe, nominal'),
      supabase.from('forum_threads').select('*').order('created_at', { ascending: false }),
      supabase.from('forum_comments').select('thread_id'),
    ]);

    const currentSmt = Number(setSmtRes.data?.data?.aktif) || 3;
    setAktifSmt(currentSmt);

    if (mhsRes.data) {
      setTotalMahasiswa(mhsRes.data.length);
      if (userEmail) {
        const found = mhsRes.data.find(
          (m) => m.email?.trim().toLowerCase() === userEmail.trim().toLowerCase()
        );
        setProfilMhs(found || null);
      } else {
        setProfilMhs(null);
      }
    }

    if (setInfoRes.data?.data) setPengumuman(setInfoRes.data.data);
    if (setMakrabRes.data?.data?.status) {
      setMakrabStatus(normalizeStatus(setMakrabRes.data.data.status));
    }

    if (jadwalRes.data) setJadwalList(jadwalRes.data);

    if (kegRes.data) {
      setOnProgressKegiatan(
        kegRes.data.filter((k) => normalizeStatus(k.status) === 'On Progress')
      );
    }

    if (makrabRes.data) {
      setMakrabStats({
        total: makrabRes.data.length,
        lunas: makrabRes.data.filter((m) => m.status === 'LUNAS').length,
        dp: makrabRes.data.filter((m) => m.status === 'DP 50%').length,
      });
    }

    if (randRes.data && randRes.data.length > 0) setLatestRandom(randRes.data[0]);
    else setLatestRandom(null);

    if (tugasRes.data) {
      const doneKey = userEmail ? `tugas_done_${userEmail}` : 'tugas_done_guest';
      const doneIds = JSON.parse(localStorage.getItem(doneKey) || '[]');
      const filteredTugas = tugasRes.data
        .filter((t) => Number(t.semester) === currentSmt && !doneIds.includes(t.id))
        .slice(0, 3);
      setUpcomingTugas(filteredTugas);
    }

    if (kasRes.data) {
      const total = kasRes.data.reduce(
        (acc, row) => (row.tipe === 'masuk' ? acc + Number(row.nominal) : acc - Number(row.nominal)),
        0
      );
      setSaldoKas(total);
    }

    if (forumRes.data) {
      setThreadTerbaru(forumRes.data.slice(0, 3));
      const sortedPopuler = [...forumRes.data]
        .sort((a, b) => {
          const upA = Array.isArray(a.upvotes) ? a.upvotes.length : 0;
          const upB = Array.isArray(b.upvotes) ? b.upvotes.length : 0;
          if (upB !== upA) return upB - upA;
          return new Date(b.created_at) - new Date(a.created_at);
        })
        .slice(0, 3);
      setThreadPopuler(sortedPopuler);
    }

    if (commentRes.data) {
      const counts = commentRes.data.reduce((acc, c) => {
        acc[c.thread_id] = (acc[c.thread_id] || 0) + 1;
        return acc;
      }, {});
      setCommentCounts(counts);
    }

    setLoading(false);
  };

  useEffect(() => {
    fetchDashboard();

    const setupChannel = () =>
      supabase
        .channel(`public-beranda-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'jadwal_kuliah' }, fetchDashboard)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'pengaturan' }, fetchDashboard)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'kegiatan' }, fetchDashboard)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'makrab' }, fetchDashboard)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'riwayat_randomizer' }, fetchDashboard)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mahasiswa' }, fetchDashboard)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'tugas_kuliah' }, fetchDashboard)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'kas_transaksi' }, fetchDashboard)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'forum_threads' }, fetchDashboard)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'forum_comments' }, fetchDashboard)
        .subscribe();

    let channel = setupChannel();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        fetchDashboard();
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
  }, [userEmail]);

  const handleStartEditInfo = () => {
    setEditJudul(pengumuman.judul || '');
    setEditIsi(pengumuman.isi || '');
    setIsEditingInfo(true);
  };

  const handleSaveInfo = async () => {
    setSavingInfo(true);
    const payload = {
      judul: editJudul.trim() || 'Info Perkuliahan SIFP013',
      isi: editIsi.trim() || 'Belum ada pengumuman terbaru.',
      updatedAt: new Date().toISOString(),
    };

    const { error } = await supabase.from('pengaturan').upsert({
      id: 'pengumuman_kelas',
      data: payload,
    });

    setSavingInfo(false);
    if (!error) {
      setPengumuman(payload);
      setIsEditingInfo(false);
    }
  };

  const kodeKelasDinamis = `${String(aktifSmt).padStart(2, '0')}SIFP013`;

  const now = new Date();
  const todayIdx = now.getDay();
  const todayName = NAMA_HARI[todayIdx];
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  const jadwalSemesterIni = jadwalList.filter(
    (j) => Number(j.semester) === Number(aktifSmt)
  );

  const jadwalToday = jadwalSemesterIni
    .filter((j) => j.hari === todayName)
    .sort((a, b) => (a.jam || '').localeCompare(b.jam || ''));

  const hasUpcomingToday =
    todayIdx !== 0 &&
    jadwalToday.some((item) => {
      const endMin = parseEndMinutes(item.jam);
      return endMin === null || endMin > currentMinutes;
    });

  let scheduleMode = 'today';
  let targetDayName = todayName;
  let displayedSchedule = jadwalToday;

  if (!hasUpcomingToday) {
    scheduleMode = 'tomorrow';
    const nextIdx = todayIdx === 0 ? 1 : (todayIdx + 1) % 7;
    targetDayName = nextIdx === 0 ? 'Senin' : NAMA_HARI[nextIdx];
    displayedSchedule = jadwalSemesterIni
      .filter((j) => j.hari === targetDayName)
      .sort((a, b) => (a.jam || '').localeCompare(b.jam || ''));
  }

  const myGroup =
    latestRandom && profilMhs
      ? (latestRandom.groups || []).find((g) =>
          (g.anggota || []).some(
            (a) =>
              (a.nim && a.nim === profilMhs.nim) ||
              a.nama?.trim().toLowerCase() === profilMhs.nama?.trim().toLowerCase()
          )
        )
      : null;

  const makrabPersen =
    makrabStats.total > 0
      ? Math.round(((makrabStats.lunas + makrabStats.dp) / makrabStats.total) * 100)
      : 0;

  const displayName = isAdmin
    ? 'Administrator'
    : profilMhs?.nama || (userEmail ? userEmail.split('@')[0] : 'Tamu SIFP013');

  const isMakrabOnProgress = makrabStatus === 'On Progress';
  const hasActiveEvents = isMakrabOnProgress || onProgressKegiatan.length > 0;

  const renderThreadMiniCard = (t) => {
    const upvotesCount = Array.isArray(t.upvotes) ? t.upvotes.length : 0;
    const replyCount = commentCounts[t.id] || 0;

    return (
      <div
        key={t.id}
        onClick={() => (onOpenThread ? onOpenThread(t.id) : setActiveTab('forum'))}
        className="p-3.5 rounded-xl border border-gray-200 hover:border-blue-400 bg-gray-50/60 hover:bg-blue-50/40 transition cursor-pointer flex items-start justify-between gap-3"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 mb-1">
            <span className="text-[10px] font-extrabold bg-indigo-100 text-indigo-800 px-1.5 py-0.5 rounded">
              SMT {t.semester || 3}
            </span>
            <span className="text-[10px] font-bold bg-gray-200/80 text-gray-700 px-1.5 py-0.5 rounded truncate max-w-[140px]">
              {t.matkul || 'Umum'}
            </span>
            <span className="text-[10px] font-bold text-rose-700">{t.kategori}</span>
          </div>
          <h4 className="font-bold text-gray-800 text-sm truncate">{t.judul}</h4>
          <p className="text-[11px] text-gray-500 mt-0.5 truncate">oleh {t.author_name}</p>
        </div>

        <div className="flex flex-col items-end gap-1 shrink-0 text-[11px] font-bold text-gray-600">
          <span className="inline-flex items-center gap-0.5 text-orange-600 bg-orange-50 px-2 py-0.5 rounded-md">
            <ArrowBigUp className="w-3.5 h-3.5 fill-orange-500" />
            {upvotesCount}
          </span>
          <span className="inline-flex items-center gap-1 text-gray-500">
            <MessageSquare className="w-3 h-3" />
            {replyCount}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* 1. HEADER SAPAAN PERSONAL DENGAN KODE SEMESTER SYNC */}
      <div className="unpam-blue rounded-2xl p-6 sm:p-8 text-white shadow-md relative overflow-hidden">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="unpam-yellow text-xs px-2.5 py-1 rounded-md font-extrabold tracking-wide">
                {kodeKelasDinamis} • SEMESTER {aktifSmt}
              </span>
              {profilMhs?.nim && (
                <span className="bg-blue-950/80 border border-blue-700 text-blue-200 text-xs px-2.5 py-1 rounded-md font-mono">
                  NIM: {profilMhs.nim}
                </span>
              )}
              {isAdmin && (
                <span className="bg-red-600 text-white text-xs px-2.5 py-1 rounded-md font-bold">
                  ADMIN MODE
                </span>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              Halo, {displayName}!
            </h1>
            <p className="text-blue-200 text-sm mt-1">
              Kelas SIFP013 — Sistem Informasi Universitas Pamulang.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {isAdmin ? (
              <button
                onClick={() => setActiveTab('admin-panel')}
                className="bg-red-600 hover:bg-red-700 text-white font-bold px-5 py-3 rounded-xl shadow-md transition flex items-center justify-center gap-2 text-sm whitespace-nowrap cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Admin Panel</span>
              </button>
            ) : isGuest ? (
              <button
                onClick={() => setActiveTab('login')}
                className="unpam-yellow hover:opacity-95 font-extrabold px-5 py-2.5 rounded-xl shadow-md transition flex items-center gap-2 text-sm whitespace-nowrap cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span>Masuk Akun Mahasiswa</span>
              </button>
            ) : (
              <button
                onClick={() => setActiveTab('profil')}
                className="bg-white/15 hover:bg-white/25 border border-white/20 text-white font-bold px-4 py-2.5 rounded-xl transition flex items-center gap-2 text-sm whitespace-nowrap cursor-pointer"
              >
                <User className="w-4 h-4 text-yellow-300" />
                <span>Profil Saya</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 2. PAPAN PENGUMUMAN KELAS */}
      <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3.5 w-full">
            <div className="p-2.5 bg-amber-100 text-amber-700 rounded-xl shrink-0 mt-0.5">
              <Megaphone className="w-5 h-5" />
            </div>

            {!isEditingInfo ? (
              <div className="flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-bold text-amber-950 text-base">{pengumuman.judul}</h3>
                  {pengumuman.updatedAt && (
                    <span className="text-[11px] text-amber-700 bg-amber-100 px-2 py-0.5 rounded font-medium">
                      Diperbarui{' '}
                      {new Date(pengumuman.updatedAt).toLocaleDateString('id-ID', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  )}
                </div>
                <p className="text-sm text-amber-900 mt-1 whitespace-pre-line leading-relaxed">
                  {pengumuman.isi}
                </p>
              </div>
            ) : (
              <div className="flex-1 space-y-2.5">
                <input
                  type="text"
                  value={editJudul}
                  onChange={(e) => setEditJudul(e.target.value)}
                  className="w-full px-3 py-1.5 bg-white border border-amber-300 rounded-xl text-sm font-bold text-gray-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  placeholder="Judul Pengumuman..."
                />
                <textarea
                  rows="2"
                  value={editIsi}
                  onChange={(e) => setEditIsi(e.target.value)}
                  className="w-full px-3 py-1.5 bg-white border border-amber-300 rounded-xl text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  placeholder="Tulis info penting untuk kelas..."
                />
                <div className="flex gap-2">
                  <button
                    onClick={handleSaveInfo}
                    disabled={savingInfo}
                    className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{savingInfo ? 'Menyimpan...' : 'Simpan Info'}</span>
                  </button>
                  <button
                    onClick={() => setIsEditingInfo(false)}
                    className="bg-white border border-amber-300 text-amber-900 text-xs font-bold px-3 py-1.5 rounded-lg inline-flex items-center gap-1 hover:bg-amber-100 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Batal</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {isAdmin && !isEditingInfo && (
            <button
              onClick={handleStartEditInfo}
              className="text-xs bg-amber-200/70 hover:bg-amber-200 text-amber-900 font-bold px-3 py-1.5 rounded-lg inline-flex items-center gap-1 shrink-0 transition cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Edit</span>
            </button>
          )}
        </div>
      </div>

      {/* GRID UTAMA: JADWAL, TUGAS & SIDEBAR RINGKASAN */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* KOLOM KIRI: JADWAL & DEADLINE TUGAS */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
              <div>
                <span
                  className={`text-xs font-extrabold px-2.5 py-1 rounded-full uppercase tracking-wide ${
                    scheduleMode === 'today'
                      ? 'bg-indigo-100 text-indigo-800'
                      : 'bg-purple-100 text-purple-800'
                  }`}
                >
                  {scheduleMode === 'today'
                    ? `Jadwal Hari Ini • ${targetDayName}`
                    : `Jadwal Berikutnya • ${targetDayName}`}
                </span>
                <h2 className="text-xl font-bold text-gray-800 mt-2">
                  Perkuliahan Semester {aktifSmt}
                </h2>
              </div>

              <button
                onClick={() => setActiveTab('jadwal')}
                className="text-xs font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 px-3.5 py-2 rounded-xl inline-flex items-center gap-1 transition cursor-pointer"
              >
                <span>Semua Jadwal</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {loading ? (
              <p className="text-sm text-gray-400 py-8 text-center">Memuat jadwal...</p>
            ) : displayedSchedule.length === 0 ? (
              <div className="p-8 bg-gray-50 border-2 border-dashed border-gray-200 rounded-xl text-center">
                <Calendar className="w-9 h-9 text-gray-400 mx-auto mb-2" />
                <p className="font-bold text-gray-700 text-sm">
                  Tidak ada jadwal kuliah di hari {targetDayName}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {displayedSchedule.map((item) => (
                  <div
                    key={item.id}
                    className="p-4 rounded-xl border border-gray-200 hover:border-indigo-300 bg-gray-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition"
                  >
                    <div>
                      <h4 className="font-bold text-gray-800 text-base">{item.matkul}</h4>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600 mt-1">
                        <span className="flex items-center gap-1">
                          <User className="w-3.5 h-3.5 text-indigo-600" />
                          {item.dosen || 'Belum ditentukan'}
                        </span>
                        <span className="flex items-center gap-1 font-semibold text-gray-700">
                          <MapPin className="w-3.5 h-3.5 text-red-500" />
                          Ruang {item.ruang || '-'}
                        </span>
                      </div>
                    </div>

                    <div className="bg-indigo-700 text-white px-3 py-1.5 rounded-lg font-bold text-xs whitespace-nowrap w-fit flex items-center gap-1.5 shadow-sm">
                      <Clock className="w-3.5 h-3.5" />
                      <span>{item.jam}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* WIDGET DEADLINE TUGAS TERDEKAT */}
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-gray-800 text-base flex items-center gap-2">
                <CheckSquare className="w-5 h-5 text-orange-600" />
                <span>Deadline Tugas</span>
              </h3>
              <button
                onClick={() => setActiveTab('tugas')}
                className="text-xs font-bold text-orange-700 bg-orange-50 hover:bg-orange-100 px-3 py-1.5 rounded-xl inline-flex items-center gap-1 transition cursor-pointer"
              >
                <span>Semua Tugas</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {upcomingTugas.length === 0 ? (
              <p className="text-xs text-gray-400 bg-gray-50 p-4 rounded-xl border border-dashed text-center">
                Tidak ada tanggungan tugas aktif saat ini.
              </p>
            ) : (
              <div className="space-y-2.5">
                {upcomingTugas.map((t) => {
                  const badge = getDeadlineBadge(t.deadline);
                  return (
                    <div
                      key={t.id}
                      onClick={() => setActiveTab('tugas')}
                      className="p-3.5 rounded-xl border border-gray-200 hover:border-orange-300 bg-gray-50/60 flex items-center justify-between gap-3 cursor-pointer transition"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                          <span className="text-[11px] font-bold text-orange-700 truncate">
                            {t.matkul}
                          </span>
                          <span className="text-[10px] font-bold bg-blue-100 text-blue-800 px-1.5 py-0.5 rounded">
                            {t.kategori || 'Mentari'}
                          </span>
                          <span className="text-[10px] font-bold bg-indigo-100 text-indigo-800 px-1.5 py-0.5 rounded">
                            {t.label || 'Digital/Online'}
                          </span>
                        </div>
                        <h4 className="font-bold text-gray-800 text-sm truncate">{t.judul}</h4>
                      </div>
                      <span
                        className={`text-xs font-extrabold px-2.5 py-1 rounded-lg shrink-0 ${badge.cls}`}
                      >
                        {badge.text}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* KOLOM KANAN: SALDO KAS, EVENT ON PROGRESS & PINTASAN */}
        <div className="space-y-6">
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold text-gray-800 text-base flex items-center gap-2">
                <Wallet className="w-5 h-5 text-emerald-600" />
                <span>Kas Kelas SIFP013</span>
              </h3>
              <button
                onClick={() => setActiveTab('anggota')}
                className="text-xs font-bold bg-blue-50 hover:bg-blue-100 text-blue-700 px-2.5 py-1 rounded-lg inline-flex items-center gap-1 transition cursor-pointer"
              >
                <Users className="w-3.5 h-3.5" />
                {totalMahasiswa} Mhs
              </button>
            </div>

            <div className="p-3.5 bg-emerald-50/70 border border-emerald-100 rounded-xl mb-3">
              <span className="text-xs text-emerald-800 block font-medium">Total Saldo Kas</span>
              {isGuest ? (
                <span className="text-xs font-bold text-emerald-900 mt-1 block">
                  Khusus Anggota Kelas (Login untuk melihat)
                </span>
              ) : (
                <span className="text-xl font-extrabold text-emerald-900">
                  Rp {saldoKas.toLocaleString('id-ID')}
                </span>
              )}
            </div>

            <button
              onClick={() => setActiveTab('kas')}
              className="w-full py-2 px-3 bg-gray-100 hover:bg-gray-200 text-gray-800 font-bold rounded-xl text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>Laporan & Transparansi Kas</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold text-gray-800 text-base flex items-center gap-2">
                <Tent className="w-5 h-5 text-blue-600" />
                <span>Event On Progress</span>
              </h3>
            </div>

            {!hasActiveEvents ? (
              <div className="p-4 bg-gray-50 border border-dashed border-gray-200 rounded-xl text-center mb-3">
                <p className="text-xs font-semibold text-gray-500">
                  Belum ada main event yang sedang On Progress.
                </p>
              </div>
            ) : (
              <div className="space-y-3 mb-3">
                {isMakrabOnProgress && (
                  <div className="p-3.5 bg-blue-50/70 border border-blue-100 rounded-xl">
                    <div className="flex justify-between items-center text-xs font-bold text-blue-900 mb-1.5">
                      <span className="flex items-center gap-1.5">
                        <span>Malam Keakraban</span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800">
                          <span className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse" />
                          On Progress
                        </span>
                      </span>
                      <span>{makrabPersen}%</span>
                    </div>
                    <div className="w-full bg-blue-200/70 rounded-full h-2 overflow-hidden mb-2">
                      <div
                        className="bg-blue-700 h-2 rounded-full transition-all duration-500"
                        style={{ width: `${makrabPersen}%` }}
                      />
                    </div>
                    <p className="text-xs text-blue-800">
                      <b>{makrabStats.lunas}</b> Lunas • <b>{makrabStats.dp}</b> DP 50%
                    </p>
                  </div>
                )}

                {onProgressKegiatan.map((keg) => (
                  <div
                    key={keg.id}
                    className="p-3 bg-gray-50 rounded-xl border border-gray-200 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-bold text-gray-800 truncate">
                      {keg.ikon || '📌'} {keg.nama}
                    </span>
                    <span className="bg-blue-100 text-blue-800 font-bold px-2 py-0.5 rounded-full shrink-0 inline-flex items-center gap-1 text-[11px]">
                      <span className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse" />
                      On Progress
                    </span>
                  </div>
                ))}
              </div>
            )}

            <button
              onClick={() => setActiveTab('kegiatan')}
              className="w-full py-2 px-3 bg-gray-100 hover:bg-gray-200 text-gray-800 font-bold rounded-xl text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>Lihat Semua Kegiatan</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
            <h3 className="font-bold text-gray-800 text-base mb-3">Pintasan Portal UNPAM</h3>
            <div className="grid grid-cols-2 gap-2.5">
              <a
                href="https://mentari.unpam.ac.id/"
                target="_blank"
                rel="noreferrer"
                className="p-3 rounded-xl border border-gray-200 hover:border-blue-500 hover:bg-blue-50/50 transition group"
              >
                <div className="flex items-center justify-between text-blue-700 font-bold text-sm">
                  <span>Mentari</span>
                  <ExternalLink className="w-3.5 h-3.5 opacity-70 group-hover:opacity-100" />
                </div>
                <p className="text-[11px] text-gray-500 mt-0.5">E-Learning & Forum</p>
              </a>

              <a
                href="https://my.unpam.ac.id/"
                target="_blank"
                rel="noreferrer"
                className="p-3 rounded-xl border border-gray-200 hover:border-yellow-500 hover:bg-yellow-50/50 transition group"
              >
                <div className="flex items-center justify-between text-yellow-700 font-bold text-sm">
                  <span>MyUNPAM</span>
                  <ExternalLink className="w-3.5 h-3.5 opacity-70 group-hover:opacity-100" />
                </div>
                <p className="text-[11px] text-gray-500 mt-0.5">KRS, KHS & Akademik</p>
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* WIDGET LIVE FORUM KELAS: THREAD POPULER & TERBARU */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-rose-100 text-rose-700 rounded-xl">
              <MessageSquare className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-gray-800 text-base flex items-center gap-2">
                <span>Forum</span>
                <span className="inline-flex items-center gap-1 text-[10px] font-extrabold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-pulse" />
                  LIVE
                </span>
              </h3>
              <p className="text-xs text-gray-500">
                Pantau Aktivitas Forum Kelas SIFP013!
              </p>
            </div>
          </div>

          <button
            onClick={() => setActiveTab('forum')}
            className="text-xs font-bold text-rose-700 hover:text-rose-900 bg-rose-50 hover:bg-rose-100 px-3.5 py-2 rounded-xl inline-flex items-center gap-1 w-fit transition cursor-pointer"
          >
            <span>Buka Forum</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {threadTerbaru.length === 0 ? (
          <p className="text-xs text-gray-400 bg-gray-50 p-5 rounded-xl border border-dashed text-center">
            Belum ada thread di forum. Klik "Buka Forum" untuk membuat postingan pertama!
          </p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Thread Populer */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-orange-700 uppercase tracking-wide">
                <Flame className="w-4 h-4" />
                <span>Thread Populer</span>
              </div>
              <div className="space-y-2">{threadPopuler.map(renderThreadMiniCard)}</div>
            </div>

            {/* Thread Terbaru */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-blue-800 uppercase tracking-wide">
                <Clock className="w-4 h-4" />
                <span>Thread Terbaru</span>
              </div>
              <div className="space-y-2">{threadTerbaru.map(renderThreadMiniCard)}</div>
            </div>
          </div>
        )}
      </div>

      {/* PREVIEW PEMBAGIAN KELOMPOK TERBARU */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-purple-100 text-purple-700 rounded-xl">
              <Dices className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-gray-800 text-base">
                {latestRandom ? `Kelompok Terbaru: ${latestRandom.judul}` : 'Pembagian Kelompok'}
              </h3>
              <p className="text-xs text-gray-500">
                {myGroup
                  ? `Kamu tergabung dalam ${myGroup.namaKelompok} (${myGroup.anggota?.length || 0} anggota)`
                  : 'Hasil acak kelompok terbaru yang di-publish admin'}
              </p>
            </div>
          </div>

          <button
            onClick={() => setActiveTab('randomlist')}
            className="text-xs font-bold text-purple-700 hover:text-purple-900 bg-purple-50 hover:bg-purple-100 px-3.5 py-2 rounded-xl inline-flex items-center gap-1 w-fit transition cursor-pointer"
          >
            <span>Lihat Semua Kelompok</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {!latestRandom ? (
          <p className="text-xs text-gray-400 bg-gray-50 p-4 rounded-xl border border-dashed text-center">
            Belum ada pembagian kelompok yang dibuat.
          </p>
        ) : myGroup ? (
          <div className="bg-purple-50/70 border border-purple-200 rounded-xl p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="font-extrabold text-purple-900 text-sm">{myGroup.namaKelompok}</span>
              <span className="text-xs bg-purple-700 text-white px-2.5 py-0.5 rounded-full font-bold">
                Kelompok Kamu
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {(myGroup.anggota || []).map((anggota, idx) => {
                const isMe =
                  profilMhs &&
                  ((anggota.nim && anggota.nim === profilMhs.nim) ||
                    anggota.nama?.trim().toLowerCase() === profilMhs.nama?.trim().toLowerCase());
                return (
                  <span
                    key={idx}
                    className={`text-xs px-2.5 py-1 rounded-lg border ${
                      isMe
                        ? 'bg-purple-700 text-white border-purple-700 font-bold'
                        : 'bg-white text-gray-700 border-purple-200 font-medium'
                    }`}
                  >
                    {idx + 1}. {anggota.nama}
                  </span>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5">
            {(latestRandom.groups || []).map((g, idx) => (
              <div
                key={idx}
                className="p-3 bg-gray-50 border border-gray-200 rounded-xl text-center"
              >
                <span className="font-bold text-purple-900 text-xs block">{g.namaKelompok}</span>
                <span className="text-[11px] text-gray-500">
                  {g.anggota?.length || 0} Anggota
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}