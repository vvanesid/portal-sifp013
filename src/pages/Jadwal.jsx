import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  Calendar,
  Clock,
  MapPin,
  User,
  Copy,
  Check,
  CalendarPlus,
  Wifi,
  Ban,
  ExternalLink,
} from 'lucide-react';

const URUTAN_HARI = { Senin: 1, Selasa: 2, Rabu: 3, Kamis: 4, Jumat: 5, Sabtu: 6 };
const BYDAY_MAP = {
  Senin: 'MO',
  Selasa: 'TU',
  Rabu: 'WE',
  Kamis: 'TH',
  Jumat: 'FR',
  Sabtu: 'SA',
};

function getKelasStatusBadge(statusKelas) {
  switch (statusKelas) {
    case 'Online':
      return {
        label: 'Online',
        cls: 'bg-sky-100 text-sky-800 border-sky-200',
        icon: <Wifi className="w-3 h-3" />,
      };
    case 'Diliburkan':
      return {
        label: 'Diliburkan',
        cls: 'bg-red-100 text-red-700 border-red-200',
        icon: <Ban className="w-3 h-3" />,
      };
    default:
      return {
        label: 'Offline',
        cls: 'bg-emerald-100 text-emerald-800 border-emerald-200',
        icon: null,
      };
  }
}

function parseTimeRange(jamStr) {
  if (!jamStr) return null;
  const matches = [...jamStr.matchAll(/(\d{1,2})[:.](\d{2})/g)];
  if (matches.length < 2) return null;
  return {
    startH: parseInt(matches[0][1], 10),
    startM: parseInt(matches[0][2], 10),
    endH: parseInt(matches[1][1], 10),
    endM: parseInt(matches[1][2], 10),
  };
}

function formatIcsDateTime(dateObj, hours, minutes) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}00`;
}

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
        const statusTxt =
          it.status_kelas && it.status_kelas !== 'Offline' ? ` [${it.status_kelas}]` : '';
        lines.push(`• ${it.jam} | *${it.matkul}*${statusTxt}`);
        lines.push(`  Ruang: ${it.ruang || '-'} (${it.dosen || '-'})`);
        if (it.catatan_kelas) lines.push(`  Info: ${it.catatan_kelas}`);
      });
      lines.push('');
    });

    navigator.clipboard.writeText(lines.join('\n').trim());
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const handleExportIcs = () => {
    if (jadwalFiltered.length === 0) return;

    const now = new Date();
    const dtStamp = now.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    const events = [];

    jadwalFiltered.forEach((item) => {
      const targetDow = URUTAN_HARI[item.hari];
      const parsedTime = parseTimeRange(item.jam);
      if (!targetDow || !parsedTime) return;

      const startDate = new Date(now);
      const diffDays = (targetDow - now.getDay() + 7) % 7;
      startDate.setDate(now.getDate() + diffDays);

      const dtStart = formatIcsDateTime(startDate, parsedTime.startH, parsedTime.startM);
      const dtEnd = formatIcsDateTime(startDate, parsedTime.endH, parsedTime.endM);
      const byDay = BYDAY_MAP[item.hari] || 'MO';
      const desc = `Dosen: ${item.dosen || '-'}\\nKelas: ${String(selectedSmt).padStart(
        2,
        '0'
      )}SIFP013${item.catatan_kelas ? `\\nInfo: ${item.catatan_kelas}` : ''}`;

      events.push(
        [
          'BEGIN:VEVENT',
          `UID:sifp013-smt${selectedSmt}-${item.id}@portal.unpam`,
          `DTSTAMP:${dtStamp}`,
          `DTSTART;TZID=Asia/Jakarta:${dtStart}`,
          `DTEND;TZID=Asia/Jakarta:${dtEnd}`,
          `RRULE:FREQ=WEEKLY;COUNT=16;BYDAY=${byDay}`,
          `SUMMARY:${item.matkul} (${item.status_kelas || 'Offline'})`,
          `LOCATION:Ruang ${item.ruang || '-'} - UNPAM Viktor`,
          `DESCRIPTION:${desc}`,
          'BEGIN:VALARM',
          'TRIGGER:-PT30M',
          'ACTION:DISPLAY',
          `DESCRIPTION:Kuliah ${item.matkul} dimulai 30 menit lagi`,
          'END:VALARM',
          'END:VEVENT',
        ].join('\r\n')
      );
    });

    const icsContent = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Portal SIFP013 UNPAM//Jadwal Kuliah//ID',
      'CALSCALE:GREGORIAN',
      ...events,
      'END:VCALENDAR',
    ].join('\r\n');

    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Jadwal-SIFP013-Semester-${selectedSmt}.ics`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <h2 className="text-2xl font-bold text-gray-800 border-l-4 border-indigo-500 pl-3">
          Jadwal Perkuliahan
        </h2>

        <div className="flex flex-wrap items-center gap-2">
          {Object.keys(groupedByHari).length > 0 && (
            <>
              <button
                onClick={handleExportIcs}
                className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 transition inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CalendarPlus className="w-3.5 h-3.5" />
                <span>Simpan ke Kalender (.ics)</span>
              </button>

              <button
                onClick={handleCopyWhatsApp}
                className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Tersalin!' : 'Salin Format WA'}</span>
              </button>
            </>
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
                {items.map((item) => {
                  const statusBadge = getKelasStatusBadge(item.status_kelas);
                  const isLinkCatatan =
                    item.catatan_kelas && /^https?:\/\//i.test(item.catatan_kelas.trim());

                  return (
                    <div
                      key={item.id}
                      className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between transition gap-3 ${
                        item.status_kelas === 'Diliburkan' ? 'bg-red-50/40' : 'hover:bg-gray-50'
                      }`}
                    >
                      <div className="space-y-1 flex-1 min-w-0">
                        <h4
                          className={`font-bold text-base sm:text-lg ${
                            item.status_kelas === 'Diliburkan'
                              ? 'line-through text-gray-400'
                              : 'text-gray-800'
                          }`}
                        >
                          {item.matkul}
                        </h4>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm text-gray-600">
                          <span className="flex items-center gap-1">
                            <User className="w-3.5 h-3.5 text-indigo-600" />
                            {item.dosen || 'Belum ditentukan'}
                          </span>
                          <span className="flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5 text-indigo-600" />
                            Ruang: {item.ruang || '-'}
                          </span>
                        </div>

                        {item.catatan_kelas && (
                          <div className="pt-1">
                            {isLinkCatatan ? (
                              <a
                                href={item.catatan_kelas.trim()}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-700 hover:underline bg-sky-50 px-3 py-1 rounded-lg border border-sky-200"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Buka Link Perkuliahan</span>
                              </a>
                            ) : (
                              <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 px-3 py-1 rounded-lg inline-block">
                                Info Kelas: {item.catatan_kelas}
                              </p>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Posisi Statis Badge Status & Jam */}
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`text-xs font-bold px-2.5 py-1.5 rounded-lg border inline-flex items-center justify-center gap-1 min-w-[92px] ${statusBadge.cls}`}
                        >
                          {statusBadge.icon}
                          <span>{statusBadge.label}</span>
                        </span>

                        <div className="bg-indigo-100 text-indigo-800 px-3 py-1.5 rounded-lg font-bold text-xs sm:text-sm whitespace-nowrap flex items-center gap-1.5">
                          <Clock className="w-4 h-4" />
                          <span>{item.jam}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}