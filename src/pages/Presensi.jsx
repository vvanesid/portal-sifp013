import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  UserCheck,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  RotateCcw,
  Plus,
  Minus,
  Cloud,
  CloudOff,
  FileSignature,
  Copy,
  Check,
  Send,
  X,
} from 'lucide-react';

const ALASAN_PRESETS = [
  'kondisi kesehatan kurang fit / sedang sakit',
  'keperluan keluarga yang mendesak',
  'urusan pekerjaan yang tidak dapat ditinggalkan',
];

export default function Presensi({ userEmail, userId, requireLogin }) {
  const [daftarSemester, setDaftarSemester] = useState([1, 2, 3]);
  const [aktifSmt, setAktifSmt] = useState(3);
  const [selectedSmt, setSelectedSmt] = useState(3);
  const [matkulList, setMatkulList] = useState([]);
  const [profilMhs, setProfilMhs] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncStatus, setSyncStatus] = useState(userId ? 'syncing' : 'local');

  // State Modal Generator Pesan Izin
  const [izinModalMatkul, setIzinModalMatkul] = useState(null);
  const [izinJenis, setIzinJenis] = useState('Izin');
  const [izinTanggal, setIzinTanggal] = useState(() =>
    new Date().toLocaleDateString('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
  );
  const [izinAlasan, setIzinAlasan] = useState(ALASAN_PRESETS[0]);
  const [izinCopied, setIzinCopied] = useState(false);

  const storageKey = userEmail ? `presensi_tracker_${userEmail}` : 'presensi_tracker_guest';
  const [records, setRecords] = useState(() =>
    JSON.parse(localStorage.getItem(storageKey) || '{}')
  );

  const persistRecords = async (updatedRecords) => {
    setRecords(updatedRecords);
    localStorage.setItem(storageKey, JSON.stringify(updatedRecords));

    if (!userId) return;

    setSyncStatus('syncing');
    const { error } = await supabase.from('presensi_mahasiswa').upsert({
      user_id: userId,
      user_email: userEmail,
      records: updatedRecords,
      updated_at: new Date().toISOString(),
    });
    setSyncStatus(error ? 'local' : 'synced');
  };

  useEffect(() => {
    let isMounted = true;

    const initData = async () => {
      const localSnapshot = JSON.parse(localStorage.getItem(storageKey) || '{}');
      if (isMounted) setRecords(localSnapshot);

      const [{ data: setRes }, { data: mhsMatkul }, cloudRes, mhsRes] = await Promise.all([
        supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
        supabase.from('matkul').select('*').order('nama', { ascending: true }),
        userId
          ? supabase
              .from('presensi_mahasiswa')
              .select('records')
              .eq('user_id', userId)
              .maybeSingle()
          : Promise.resolve({ data: null }),
        userEmail
          ? supabase
              .from('mahasiswa')
              .select('nim, nama')
              .ilike('email', userEmail.trim())
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ]);

      if (!isMounted) return;

      if (setRes?.data) {
        const list = setRes.data.list || [1, 2, 3];
        const aktif = setRes.data.aktif || list[list.length - 1];
        setDaftarSemester(list);
        setAktifSmt(aktif);
        setSelectedSmt((prev) => (list.includes(prev) ? prev : aktif));
      }

      if (mhsMatkul) setMatkulList(mhsMatkul);
      if (mhsRes?.data) setProfilMhs(mhsRes.data);

      if (userId) {
        const cloudRecords = cloudRes?.data?.records;
        if (cloudRecords && Object.keys(cloudRecords).length > 0) {
          setRecords(cloudRecords);
          localStorage.setItem(storageKey, JSON.stringify(cloudRecords));
          setSyncStatus('synced');
        } else if (Object.keys(localSnapshot).length > 0) {
          await supabase.from('presensi_mahasiswa').upsert({
            user_id: userId,
            user_email: userEmail,
            records: localSnapshot,
            updated_at: new Date().toISOString(),
          });
          if (isMounted) setSyncStatus('synced');
        } else {
          setSyncStatus('synced');
        }
      } else {
        setSyncStatus('local');
      }

      setLoading(false);
    };

    initData();
    return () => {
      isMounted = false;
    };
  }, [userId, storageKey, userEmail]);

  const updateCount = (matkulId, field, delta) => {
    const current = records[matkulId] || { hadir: 0, izin: 0, alfa: 0, target: 14 };
    const nextVal = Math.max(0, (current[field] || 0) + delta);
    const updated = {
      ...records,
      [matkulId]: { ...current, [field]: nextVal },
    };
    persistRecords(updated);
  };

  const updateTarget = (matkulId, targetVal) => {
    const current = records[matkulId] || { hadir: 0, izin: 0, alfa: 0, target: 14 };
    const updated = {
      ...records,
      [matkulId]: { ...current, target: Number(targetVal) },
    };
    persistRecords(updated);
  };

  const resetMatkul = (matkulId) => {
    const updated = {
      ...records,
      [matkulId]: { hadir: 0, izin: 0, alfa: 0, target: 14 },
    };
    persistRecords(updated);
  };

  const openIzinGenerator = (matkulObj) => {
    setIzinModalMatkul(matkulObj);
    setIzinJenis('Izin');
    setIzinCopied(false);
  };

  const buildIzinMessage = () => {
    if (!izinModalMatkul) return '';
    const namaMhs = profilMhs?.nama || '[Nama Lengkap Anda]';
    const nimMhs = profilMhs?.nim || '[NIM Anda]';
    const kodeKelas = `${String(selectedSmt || aktifSmt).padStart(2, '0')}SIFP013`;
    const namaDosen =
      izinModalMatkul.dosen && izinModalMatkul.dosen !== 'Belum ditentukan'
        ? izinModalMatkul.dosen
        : 'Bapak/Ibu Dosen';

    return [
      `Assalamu'alaikum Wr. Wb. / Selamat pagi/siang ${namaDosen},`,
      '',
      `Mohon maaf mengganggu waktunya. Saya mahasiswa Program Studi Sistem Informasi Universitas Pamulang:`,
      `• Nama: ${namaMhs}`,
      `• NIM: ${nimMhs}`,
      `• Kelas: ${kodeKelas}`,
      `• Mata Kuliah: ${izinModalMatkul.nama}`,
      '',
      `Bermaksud mengajukan permohonan *${izinJenis.toUpperCase()}* tidak dapat mengikuti perkuliahan pada hari/tanggal *${izinTanggal}* dikarenakan ${izinAlasan.trim()}.`,
      '',
      `Demikian pemberitahuan ini saya sampaikan. Atas perhatian dan kebijaksanaan Bapak/Ibu, saya ucapkan terima kasih.`,
      '',
      `Hormat saya,`,
      `${namaMhs}`,
    ].join('\n');
  };

  const handleCopyIzin = () => {
    navigator.clipboard.writeText(buildIzinMessage());
    setIzinCopied(true);
    setTimeout(() => setIzinCopied(false), 2500);
  };

  const filteredMatkul = matkulList.filter((m) => Number(m.semester) === Number(selectedSmt));

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-teal-500 pl-3">
                Tracker Presensi & Batas Alfa
              </h2>
              {userId ? (
                <span
                  className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                    syncStatus === 'syncing'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-teal-50 text-teal-800 border border-teal-200'
                  }`}
                >
                  <Cloud className="w-3 h-3" />
                  <span>{syncStatus === 'syncing' ? 'Menyimpan...' : 'Tersinkron ke Cloud'}</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => requireLogin?.('presensi')}
                  className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-gray-100 hover:bg-blue-50 text-gray-700 hover:text-blue-800 border border-gray-200 cursor-pointer"
                >
                  <CloudOff className="w-3 h-3" />
                  <span>Simpan Lokal • Login untuk Cloud Sync</span>
                </button>
              )}
            </div>
            <p className="text-xs text-gray-500 mt-1 pl-4">
              Catatan pribadi untuk memantau syarat minimal kehadiran 75% sebelum UAS.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="https://my.unpam.ac.id/"
              target="_blank"
              rel="noreferrer"
              className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-blue-800 hover:bg-blue-900 text-white inline-flex items-center gap-1.5 shadow-sm transition"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Cek Resmi di MyUNPAM</span>
            </a>

            <div className="flex gap-1.5 overflow-x-auto">
              {daftarSemester.map((smt) => (
                <button
                  key={smt}
                  onClick={() => setSelectedSmt(smt)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition cursor-pointer ${
                    Number(selectedSmt) === Number(smt)
                      ? 'bg-teal-700 text-white shadow-sm'
                      : 'bg-teal-50 text-teal-800 hover:bg-teal-100'
                  }`}
                >
                  SMT {smt}
                </button>
              ))}
            </div>
          </div>
        </div>

        {loading ? (
          <p className="text-sm text-gray-400 text-center py-8">Memuat daftar mata kuliah...</p>
        ) : filteredMatkul.length === 0 ? (
          <div className="p-8 bg-gray-50 border-2 border-dashed rounded-xl text-center text-sm text-gray-500">
            Belum ada data mata kuliah di Semester {selectedSmt}.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredMatkul.map((m) => {
              const rec = records[m.id] || { hadir: 0, izin: 0, alfa: 0, target: 14 };
              const target = rec.target || 14;
              const maxAbsen = Math.floor(target * 0.25);
              const totalAbsen = rec.alfa + rec.izin;
              const sisaJatah = maxAbsen - totalAbsen;
              const totalTercatat = rec.hadir + rec.izin + rec.alfa;
              const persenHadir =
                totalTercatat > 0 ? Math.round((rec.hadir / totalTercatat) * 100) : 100;

              let statusBadge = {
                text: `Aman (Sisa jatah absen: ${Math.max(0, sisaJatah)}x)`,
                cls: 'bg-emerald-100 text-emerald-800',
                icon: <CheckCircle2 className="w-3.5 h-3.5" />,
              };
              if (sisaJatah < 0) {
                statusBadge = {
                  text: `Melewati Batas Absen (${Math.abs(sisaJatah)}x)`,
                  cls: 'bg-red-100 text-red-800',
                  icon: <AlertTriangle className="w-3.5 h-3.5" />,
                };
              } else if (sisaJatah <= 1) {
                statusBadge = {
                  text: `Waspada! Sisa jatah absen ${sisaJatah}x`,
                  cls: 'bg-amber-100 text-amber-800',
                  icon: <AlertTriangle className="w-3.5 h-3.5" />,
                };
              }

              return (
                <div
                  key={m.id}
                  className="p-5 rounded-2xl border border-gray-200 bg-white shadow-sm flex flex-col justify-between gap-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-bold text-gray-800 text-base">{m.nama}</h3>
                        <p className="text-xs text-gray-500">{m.dosen || '-'}</p>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openIzinGenerator(m)}
                          title="Buat template pesan izin/sakit ke dosen"
                          className="px-2.5 py-1.5 text-xs font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg inline-flex items-center gap-1 transition cursor-pointer"
                        >
                          <FileSignature className="w-3.5 h-3.5" />
                          <span>Buat Izin WA</span>
                        </button>
                        <button
                          onClick={() => resetMatkul(m.id)}
                          title="Reset hitungan matkul ini"
                          className="p-1.5 text-gray-400 hover:text-red-600 rounded-lg hover:bg-gray-100 transition cursor-pointer"
                        >
                          <RotateCcw className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`text-xs font-bold px-2.5 py-1 rounded-lg inline-flex items-center gap-1.5 ${statusBadge.cls}`}
                      >
                        {statusBadge.icon}
                        <span>{statusBadge.text}</span>
                      </span>

                      <div className="flex items-center gap-1.5 text-xs text-gray-600">
                        <span>Total Pertemuan:</span>
                        <select
                          value={target}
                          onChange={(e) => updateTarget(m.id, e.target.value)}
                          className="bg-gray-100 border border-gray-200 rounded-lg px-2 py-0.5 font-bold text-gray-800"
                        >
                          <option value={14}>14x (2 SKS)</option>
                          <option value={16}>16x (3 SKS)</option>
                          <option value={21}>21x (3 SKS)</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Counter Hadir, Izin/Sakit, Alfa */}
                  <div className="grid grid-cols-3 gap-2 pt-3 border-t border-gray-100">
                    {/* Hadir */}
                    <div className="p-2.5 rounded-xl bg-emerald-50/70 border border-emerald-100 text-center">
                      <span className="text-[11px] font-bold text-emerald-800 block">Hadir</span>
                      <span className="text-lg font-extrabold text-emerald-900 block my-1">
                        {rec.hadir}
                      </span>
                      <div className="flex justify-center gap-1.5">
                        <button
                          onClick={() => updateCount(m.id, 'hadir', -1)}
                          className="w-6 h-6 rounded-lg bg-white border border-emerald-200 flex items-center justify-center text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => updateCount(m.id, 'hadir', 1)}
                          className="w-6 h-6 rounded-lg bg-emerald-600 text-white flex items-center justify-center hover:bg-emerald-700 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {/* Izin / Sakit */}
                    <div className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-100 text-center">
                      <span className="text-[11px] font-bold text-amber-800 block">Izin/Sakit</span>
                      <span className="text-lg font-extrabold text-amber-900 block my-1">
                        {rec.izin}
                      </span>
                      <div className="flex justify-center gap-1.5">
                        <button
                          onClick={() => updateCount(m.id, 'izin', -1)}
                          className="w-6 h-6 rounded-lg bg-white border border-amber-200 flex items-center justify-center text-amber-800 hover:bg-amber-100 cursor-pointer"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => {
                            updateCount(m.id, 'izin', 1);
                            openIzinGenerator(m);
                          }}
                          className="w-6 h-6 rounded-lg bg-amber-500 text-white flex items-center justify-center hover:bg-amber-600 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {/* Alfa */}
                    <div className="p-2.5 rounded-xl bg-red-50/70 border border-red-100 text-center">
                      <span className="text-[11px] font-bold text-red-800 block">Alfa</span>
                      <span className="text-lg font-extrabold text-red-900 block my-1">
                        {rec.alfa}
                      </span>
                      <div className="flex justify-center gap-1.5">
                        <button
                          onClick={() => updateCount(m.id, 'alfa', -1)}
                          className="w-6 h-6 rounded-lg bg-white border border-red-200 flex items-center justify-center text-red-800 hover:bg-red-100 cursor-pointer"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => updateCount(m.id, 'alfa', 1)}
                          className="w-6 h-6 rounded-lg bg-red-600 text-white flex items-center justify-center hover:bg-red-700 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-gray-500 pt-1">
                    <span className="inline-flex items-center gap-1">
                      <UserCheck className="w-3.5 h-3.5 text-teal-600" />
                      Tercatat: {totalTercatat} / {target} pertemuan
                    </span>
                    <span className="font-bold text-gray-700">Rasio Hadir: {persenHadir}%</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* MODAL GENERATOR PESAN IZIN / SAKIT KE DOSEN */}
      {izinModalMatkul && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-xl border border-gray-200 max-w-lg w-full overflow-hidden">
            <div className="bg-amber-600 text-white px-5 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileSignature className="w-5 h-5" />
                <div>
                  <h3 className="font-bold text-base">Generator Pesan Izin Kuliah</h3>
                  <p className="text-xs text-amber-100">{izinModalMatkul.nama}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIzinModalMatkul(null)}
                className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">
                    Jenis Keterangan
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {['Izin', 'Sakit'].map((j) => (
                      <button
                        key={j}
                        type="button"
                        onClick={() => setIzinJenis(j)}
                        className={`py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                          izinJenis === j
                            ? 'bg-amber-600 text-white border-amber-600'
                            : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                        }`}
                      >
                        {j}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">
                    Hari & Tanggal Kuliah
                  </label>
                  <input
                    type="text"
                    value={izinTanggal}
                    onChange={(e) => setIzinTanggal(e.target.value)}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-xs font-medium"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Alasan Ketidakhadiran
                </label>
                <input
                  type="text"
                  value={izinAlasan}
                  onChange={(e) => setIzinAlasan(e.target.value)}
                  className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-xs"
                />
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {ALASAN_PRESETS.map((preset, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setIzinAlasan(preset)}
                      className="text-[11px] bg-gray-100 hover:bg-amber-50 text-gray-600 hover:text-amber-800 px-2.5 py-1 rounded-lg border border-gray-200 cursor-pointer"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Pratinjau Pesan Siap Kirim
                </label>
                <pre className="p-3.5 bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-800 whitespace-pre-wrap font-sans leading-relaxed max-h-48 overflow-y-auto">
                  {buildIzinMessage()}
                </pre>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={handleCopyIzin}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-gray-100 hover:bg-gray-200 text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {izinCopied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{izinCopied ? 'Pesan Tersalin!' : 'Salin Teks'}</span>
                </button>

                <a
                  href={`https://wa.me/?text=${encodeURIComponent(buildIzinMessage())}`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 shadow-sm"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Buka WhatsApp</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}