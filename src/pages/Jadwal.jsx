import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  escapeIcsText,
  onPortalEvent,
  readStorageJson,
  sanitizeHttpUrl,
  sanitizePlainText,
  writeStorageJson,
} from '../utils/portalUtils';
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
  RefreshCw,
} from 'lucide-react';

const JADWAL_CACHE_KEY = 'sifp013_jadwal_cache_v2';
const JADWAL_SELECT_COLUMNS =
  'id, semester, hari, jam, matkul, dosen, ruang, status_kelas, catatan_kelas';
const AKADEMIK_EVENT_NAME = PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated';
const STRICT_MODE_JOIN_DELAY_MS = 60;

const URUTAN_HARI = {
  Senin: 1,
  Selasa: 2,
  Rabu: 3,
  Kamis: 4,
  Jumat: 5,
  Sabtu: 6,
  Minggu: 7,
};

const NAMA_HARI_JS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

const BYDAY_MAP = {
  Senin: 'MO',
  Selasa: 'TU',
  Rabu: 'WE',
  Kamis: 'TH',
  Jumat: 'FR',
  Sabtu: 'SA',
  Minggu: 'SU',
};

const VALID_STATUS_KELAS = new Set(['Offline', 'Online', 'Diliburkan']);

function normalizeDayLabel(rawHari) {
  const clean = sanitizePlainText(rawHari, { maxLen: 24 });
  if (!clean) return '';
  const lower = clean.toLowerCase();
  if (lower.includes('senin')) return 'Senin';
  if (lower.includes('selasa')) return 'Selasa';
  if (lower.includes('rabu')) return 'Rabu';
  if (lower.includes('kamis')) return 'Kamis';
  if (lower.includes('jumat') || lower.includes("jum'at")) return 'Jumat';
  if (lower.includes('sabtu')) return 'Sabtu';
  if (lower.includes('minggu')) return 'Minggu';
  return clean;
}

function sanitizeSemesterList(rawList) {
  if (!Array.isArray(rawList)) return [1, 2, 3];
  const valid = Array.from(
    new Set(
      rawList
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 14)
    )
  ).sort((a, b) => a - b);
  return valid.length > 0 ? valid : [1, 2, 3];
}

function normalizeJadwalRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.id === null || row.id === undefined) return null;

  const hariNormalized = normalizeDayLabel(row.hari);
  const statusRaw = sanitizePlainText(row.status_kelas, { maxLen: 24 });
  const smtNum = Number(row.semester);

  return {
    id: String(row.id),
    semester: Number.isInteger(smtNum) && smtNum >= 1 && smtNum <= 14 ? smtNum : 3,
    hari: hariNormalized || 'Senin',
    jam: sanitizePlainText(row.jam, { maxLen: 40 }),
    matkul: sanitizePlainText(row.matkul, { maxLen: 140 }) || 'Mata Kuliah',
    dosen: sanitizePlainText(row.dosen, { maxLen: 120 }),
    ruang: sanitizePlainText(row.ruang, { maxLen: 50 }),
    status_kelas: VALID_STATUS_KELAS.has(statusRaw) ? statusRaw : 'Offline',
    catatan_kelas: sanitizePlainText(row.catatan_kelas, { maxLen: 300 }),
  };
}

function readJadwalCache() {
  const parsed = readStorageJson(JADWAL_CACHE_KEY, null);
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Array.isArray(parsed.jadwalList)
  ) {
    const daftarSemester = sanitizeSemesterList(parsed.daftarSemester);
    const parsedAktif = Number(parsed.aktifSmt);
    const aktifSmt =
      Number.isInteger(parsedAktif) && parsedAktif >= 1 && parsedAktif <= 14
        ? parsedAktif
        : daftarSemester[daftarSemester.length - 1] || 3;

    return {
      daftarSemester,
      aktifSmt,
      jadwalList: parsed.jadwalList.map(normalizeJadwalRow).filter(Boolean),
    };
  }
  return null;
}

function writeJadwalCache(payload) {
  writeStorageJson(JADWAL_CACHE_KEY, {
    daftarSemester: sanitizeSemesterList(payload.daftarSemester),
    aktifSmt: Number(payload.aktifSmt) || 3,
    jadwalList: (Array.isArray(payload.jadwalList) ? payload.jadwalList : [])
      .map(normalizeJadwalRow)
      .filter(Boolean),
  });
}

function getKelasStatusBadge(statusKelas) {
  switch (statusKelas) {
    case 'Online':
      return {
        label: 'Online',
        cls: 'badge-info',
        icon: <Wifi className="w-3 h-3" />,
      };
    case 'Diliburkan':
      return {
        label: 'Diliburkan',
        cls: 'badge-danger',
        icon: <Ban className="w-3 h-3" />,
      };
    default:
      return {
        label: 'Offline',
        cls: 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)]',
        icon: null,
      };
  }
}

function parseTimeRange(jamStr) {
  if (!jamStr) return null;
  const matches = [...String(jamStr).matchAll(/(\d{1,2})[:.](\d{2})/g)];
  if (matches.length < 2) return null;

  const startH = parseInt(matches[0][1], 10);
  const startM = parseInt(matches[0][2], 10);
  const endH = parseInt(matches[1][1], 10);
  const endM = parseInt(matches[1][2], 10);

  if (
    startH < 0 ||
    startH > 23 ||
    endH < 0 ||
    endH > 23 ||
    startM < 0 ||
    startM > 59 ||
    endM < 0 ||
    endM > 59
  ) {
    return null;
  }

  return { startH, startM, endH, endM };
}

function getJakartaNowParts(timestamp) {
  const dateObj = new Date(timestamp);
  try {
    const parts = new Intl.DateTimeFormat('id-ID', {
      weekday: 'long',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'Asia/Jakarta',
    }).formatToParts(dateObj);

    const weekdayPart = parts.find((p) => p.type === 'weekday')?.value || '';
    const hourPart = Number(parts.find((p) => p.type === 'hour')?.value);
    const minutePart = Number(parts.find((p) => p.type === 'minute')?.value);

    const todayName = normalizeDayLabel(weekdayPart) || NAMA_HARI_JS[dateObj.getDay()];
    const nowMinutes =
      Number.isFinite(hourPart) && Number.isFinite(minutePart)
        ? hourPart * 60 + minutePart
        : dateObj.getHours() * 60 + dateObj.getMinutes();

    return { todayName, nowMinutes };
  } catch {
    return {
      todayName: NAMA_HARI_JS[dateObj.getDay()],
      nowMinutes: dateObj.getHours() * 60 + dateObj.getMinutes(),
    };
  }
}

function isClassLiveNow(item, todayName, nowMinutes) {
  if (!item || item.hari !== todayName || item.status_kelas === 'Diliburkan') return false;
  const range = parseTimeRange(item.jam);
  if (!range) return false;
  const startMinutes = range.startH * 60 + range.startM;
  const endMinutes = range.endH * 60 + range.endM;
  return nowMinutes >= startMinutes && nowMinutes < endMinutes;
}

function formatIcsDateTime(dateObj, hours, minutes) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}00`;
}

export default function Jadwal({ showAlert }) {
  const portalCtx = usePortalData();
  const initialCache = useMemo(() => readJadwalCache(), []);

  const [daftarSemester, setDaftarSemester] = useState(
    () =>
      initialCache?.daftarSemester ||
      (Array.isArray(portalCtx?.daftarSemester)
        ? sanitizeSemesterList(portalCtx.daftarSemester)
        : [1, 2, 3])
  );
  const [selectedSmt, setSelectedSmt] = useState(
    () => Number(portalCtx?.aktifSmt) || initialCache?.aktifSmt || 3
  );
  const [jadwalList, setJadwalList] = useState(() => initialCache?.jadwalList || []);
  const [onlyToday, setOnlyToday] = useState(false);
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [nowTimestamp, setNowTimestamp] = useState(() => Date.now());

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const lastFetchRef = useRef(0);
  const copyTimerRef = useRef(null);
  const userPickedSmtRef = useRef(false);
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Sinkronisasi daftar semester & semester aktif dari PortalContext bila user belum memilih manual
  useEffect(() => {
    if (Array.isArray(portalCtx?.daftarSemester) && portalCtx.daftarSemester.length > 0) {
      const nextList = sanitizeSemesterList(portalCtx.daftarSemester);
      setDaftarSemester(nextList);

      const ctxSmt = Number(portalCtx?.aktifSmt);
      if (!userPickedSmtRef.current && ctxSmt && nextList.includes(ctxSmt)) {
        setSelectedSmt(ctxSmt);
      }
    }
  }, [portalCtx?.daftarSemester, portalCtx?.aktifSmt]);

  // Pembaruan jam berjalan tiap 1 menit agar badge "Berlangsung" & "Berikutnya" tetap akurat
  useEffect(() => {
    const syncClock = () => {
      if (!document.hidden) {
        setNowTimestamp(Date.now());
      }
    };
    const intervalId = window.setInterval(syncClock, 60000);
    document.addEventListener('visibilitychange', syncClock);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', syncClock);
    };
  }, []);

  const fetchJadwal = useCallback(
    async (isManual = false) => {
      if (!isSupabaseConfigured) {
        if (isMountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
        return;
      }

      if (isManual) {
        if (!refreshRateLimiterRef.current.tryAcquire()) return;
        setRefreshing(true);
      }

      const seq = ++fetchSeqRef.current;
      lastFetchRef.current = Date.now();

      try {
        const [settingRes, jadwalRes] = await Promise.all([
          supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle(),
          supabase.from('jadwal_kuliah').select(JADWAL_SELECT_COLUMNS),
        ]);

        if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

        let nextList = Array.isArray(portalCtx?.daftarSemester)
          ? sanitizeSemesterList(portalCtx.daftarSemester)
          : [1, 2, 3];
        let nextAktif = Number(portalCtx?.aktifSmt) || nextList[nextList.length - 1] || 3;

        if (!settingRes.error && settingRes.data?.data) {
          nextList = sanitizeSemesterList(settingRes.data.data.list);
          nextAktif =
            Number(settingRes.data.data.aktif) || nextList[nextList.length - 1] || 3;
          setDaftarSemester(nextList);
          setSelectedSmt((prev) =>
            userPickedSmtRef.current && nextList.includes(Number(prev))
              ? Number(prev)
              : nextAktif
          );
        }

        if (!jadwalRes.error && Array.isArray(jadwalRes.data)) {
          const normalized = jadwalRes.data.map(normalizeJadwalRow).filter(Boolean);
          setJadwalList(normalized);
          writeJadwalCache({
            daftarSemester: nextList,
            aktifSmt: nextAktif,
            jadwalList: normalized,
          });
        }
      } catch {
        // Pertahankan cache terakhir saat offline atau gangguan jaringan
      } finally {
        if (isMountedRef.current && seq === fetchSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [portalCtx?.aktifSmt, portalCtx?.daftarSemester]
  );

  useEffect(() => {
    fetchJadwal(false);

    const debouncedFetch = createDebouncedFn(() => {
      fetchJadwal(false);
    }, 300);

    let cancelled = false;
    let channel = null;

    const setupChannel = () => {
      if (!isSupabaseConfigured || cancelled || !isMountedRef.current) return null;
      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      return supabase
        .channel(`public-jadwal-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'jadwal_kuliah' },
          debouncedFetch
        )
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'pengaturan',
            filter: 'id=eq.semester_jadwal',
          },
          debouncedFetch
        )
        .subscribe();
    };

    const joinTimer = window.setTimeout(() => {
      channel = setupChannel();
    }, STRICT_MODE_JOIN_DELAY_MS);

    const unsubJadwalEvent = onPortalEvent(PORTAL_EVENTS.JADWAL_UPDATED, debouncedFetch);
    const unsubAkademikEvent = onPortalEvent(AKADEMIK_EVENT_NAME, debouncedFetch);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 15000) {
        fetchJadwal(false);
        if (channel) {
          supabase.removeChannel(channel);
          channel = setupChannel();
        }
      }
    };

    const handleStorageSync = (e) => {
      if (e.key === JADWAL_CACHE_KEY) {
        const synced = readJadwalCache();
        if (synced && isMountedRef.current) {
          setDaftarSemester(synced.daftarSemester);
          setJadwalList(synced.jadwalList);
        }
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      unsubJadwalEvent();
      unsubAkademikEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [fetchJadwal]);

  const { todayName, nowMinutes } = useMemo(
    () => getJakartaNowParts(nowTimestamp),
    [nowTimestamp]
  );

  const jadwalFiltered = useMemo(
    () =>
      jadwalList
        .filter((item) => Number(item.semester) === Number(selectedSmt))
        .filter((item) => (!onlyToday ? true : item.hari === todayName))
        .sort((a, b) => {
          const diffHari = (URUTAN_HARI[a.hari] || 99) - (URUTAN_HARI[b.hari] || 99);
          if (diffHari !== 0) return diffHari;
          return (a.jam || '').localeCompare(b.jam || '');
        }),
    [jadwalList, selectedSmt, onlyToday, todayName]
  );

  const todayCount = useMemo(
    () =>
      jadwalList.filter(
        (item) => Number(item.semester) === Number(selectedSmt) && item.hari === todayName
      ).length,
    [jadwalList, selectedSmt, todayName]
  );

  const nextUpcomingTodayId = useMemo(() => {
    const nextItem = jadwalFiltered.find((item) => {
      if (item.hari !== todayName || item.status_kelas === 'Diliburkan') return false;
      const range = parseTimeRange(item.jam);
      if (!range) return false;
      const startMinutes = range.startH * 60 + range.startM;
      return startMinutes > nowMinutes;
    });
    return nextItem?.id ?? null;
  }, [jadwalFiltered, todayName, nowMinutes]);

  const groupedByHari = useMemo(
    () =>
      jadwalFiltered.reduce((acc, item) => {
        if (!acc[item.hari]) acc[item.hari] = [];
        acc[item.hari].push(item);
        return acc;
      }, {}),
    [jadwalFiltered]
  );

  const handleCopyWhatsApp = useCallback(async () => {
    if (Object.keys(groupedByHari).length === 0) return;

    const kodeKelas = `${String(selectedSmt).padStart(2, '0')}SIFP013`;
    const lines = [`*JADWAL KULIAH ${kodeKelas} • SMT ${selectedSmt}*\n`];
    Object.entries(groupedByHari).forEach(([hari, items]) => {
      lines.push(`📅 *${hari.toUpperCase()}*`);
      items.forEach((it) => {
        const cleanMatkul = sanitizePlainText(it.matkul, { maxLen: 120 });
        const cleanJam = sanitizePlainText(it.jam, { maxLen: 40 });
        const cleanRuang = sanitizePlainText(it.ruang || '-', { maxLen: 60 });
        const cleanDosen = sanitizePlainText(it.dosen || '-', { maxLen: 100 });
        const cleanCatatan = sanitizePlainText(it.catatan_kelas || '', { maxLen: 220 });
        const statusTxt =
          it.status_kelas && it.status_kelas !== 'Offline' ? ` [${it.status_kelas}]` : '';
        lines.push(`• ${cleanJam} | *${cleanMatkul}*${statusTxt}`);
        lines.push(`  Ruang: ${cleanRuang} (${cleanDosen})`);
        if (cleanCatatan) lines.push(`  Info: ${cleanCatatan}`);
      });
      lines.push('');
    });

    const success = await copyToClipboard(lines.join('\n').trim());
    if (!success) {
      showAlert?.('Gagal menyalin jadwal.', 'error');
      return;
    }

    setCopied(true);
    showAlert?.('Jadwal tersalin.', 'sukses');
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopied(false);
    }, 2500);
  }, [groupedByHari, selectedSmt, showAlert]);

  const handleExportIcs = useCallback(() => {
    if (jadwalFiltered.length === 0) return;

    const now = new Date();
    const dtStamp = now.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    const events = [];

    jadwalFiltered.forEach((item) => {
      const targetDow = URUTAN_HARI[item.hari];
      const parsedTime = parseTimeRange(item.jam);
      if (!targetDow || !parsedTime) return;

      const jsDow = targetDow === 7 ? 0 : targetDow;
      const startDate = new Date(now);
      const diffDays = (jsDow - now.getDay() + 7) % 7;
      startDate.setDate(now.getDate() + diffDays);

      const dtStart = formatIcsDateTime(startDate, parsedTime.startH, parsedTime.startM);
      const dtEnd = formatIcsDateTime(startDate, parsedTime.endH, parsedTime.endM);
      const byDay = BYDAY_MAP[item.hari] || 'MO';
      const kodeKelas = `${String(selectedSmt).padStart(2, '0')}SIFP013`;
      const descRaw = `Dosen: ${item.dosen || '-'}\nKelas: ${kodeKelas}${
        item.catatan_kelas ? `\nInfo: ${item.catatan_kelas}` : ''
      }`;

      events.push(
        [
          'BEGIN:VEVENT',
          `UID:sifp013-smt${selectedSmt}-${item.id}@portal.unpam`,
          `DTSTAMP:${dtStamp}`,
          `DTSTART;TZID=Asia/Jakarta:${dtStart}`,
          `DTEND;TZID=Asia/Jakarta:${dtEnd}`,
          `RRULE:FREQ=WEEKLY;COUNT=16;BYDAY=${byDay}`,
          `SUMMARY:${escapeIcsText(`${item.matkul} (${item.status_kelas || 'Offline'})`)}`,
          `LOCATION:${escapeIcsText(`Ruang ${item.ruang || '-'} - UNPAM Viktor`)}`,
          `DESCRIPTION:${escapeIcsText(descRaw)}`,
          'BEGIN:VALARM',
          'TRIGGER:-PT30M',
          'ACTION:DISPLAY',
          `DESCRIPTION:${escapeIcsText(`${item.matkul} mulai 30 menit lagi`)}`,
          'END:VALARM',
          'END:VEVENT',
        ].join('\r\n')
      );
    });

    if (events.length === 0) {
      showAlert?.('Format jam jadwal belum valid untuk ekspor .ics.', 'warning');
      return;
    }

    const icsContent = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Portal SIFP013 UNPAM//Jadwal Kuliah//ID',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      ...events,
      'END:VCALENDAR',
    ].join('\r\n');

    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Jadwal-${String(selectedSmt).padStart(2, '0')}SIFP013-Semester-${selectedSmt}.ics`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showAlert?.('File kalender .ics diunduh.', 'sukses');
  }, [jadwalFiltered, selectedSmt, showAlert]);

  return (
    <div className="surface-card rounded-2xl overflow-hidden animate-fade-in">
      {/* Garis Aksen Atas */}
      <div
        aria-hidden="true"
        className="h-[2.5px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8]"
      />

      <div className="p-5 sm:p-6 space-y-5">
        {/* Header & Kontrol */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] tracking-tight">
                Jadwal Kuliah
              </h2>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                Ruang, status kelas &amp; ekspor .ics
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {todayCount > 0 && (
              <button
                type="button"
                aria-pressed={onlyToday}
                onClick={() => setOnlyToday((prev) => !prev)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all duration-200 active:scale-95 inline-flex items-center gap-1.5 cursor-pointer ${
                  onlyToday ? 'btn-warning' : 'badge-warning hover:opacity-90'
                }`}
              >
                <span className="tabular-nums">Hari Ini ({todayCount})</span>
              </button>
            )}

            {Object.keys(groupedByHari).length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleExportIcs}
                  className="btn-ghost px-3 py-1.5 text-xs"
                >
                  <CalendarPlus className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                  <span>.ics</span>
                </button>

                <button
                  type="button"
                  onClick={handleCopyWhatsApp}
                  className={`${copied ? 'btn-success' : 'btn-primary'} px-3.5 py-1.5 text-xs`}
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'Tersalin' : 'Salin WA'}</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => fetchJadwal(true)}
              disabled={refreshing}
              aria-label="Muat ulang jadwal"
              title="Muat ulang jadwal"
              className="w-9 h-9 rounded-full bg-transparent hover:bg-[var(--bg-muted)] border border-transparent hover:border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-all duration-200 active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 ${
                  refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''
                }`}
              />
            </button>
          </div>
        </div>

        {/* Pilih Semester — Segmented Control */}
        <div className="pb-2 border-b border-[var(--border-subtle)] overflow-x-auto no-scrollbar">
          <div className="segmented-control" role="group" aria-label="Pilih semester">
            {daftarSemester.map((smt) => {
              const isSelected = Number(selectedSmt) === Number(smt);
              return (
                <button
                  key={smt}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    userPickedSmtRef.current = true;
                    setSelectedSmt(smt);
                    setOnlyToday(false);
                  }}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors duration-200 whitespace-nowrap cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Semester {smt}
                </button>
              );
            })}
          </div>
        </div>

        {/* Daftar Jadwal */}
        {loading ? (
          <div className="space-y-3" aria-hidden="true">
            {[1, 2, 3].map((n) => (
              <div key={n} className="surface-subcard rounded-2xl p-4 space-y-3">
                <div className="h-4 w-28 rounded skeleton-shimmer" />
                <div className="flex items-center justify-between gap-3">
                  <div className="space-y-2 flex-1">
                    <div className="h-4 w-56 max-w-[70%] rounded skeleton-shimmer" />
                    <div className="h-3 w-40 rounded skeleton-shimmer" />
                  </div>
                  <div className="h-7 w-24 rounded-lg skeleton-shimmer shrink-0" />
                </div>
              </div>
            ))}
          </div>
        ) : Object.keys(groupedByHari).length === 0 ? (
          <div className="surface-subcard p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center space-y-2">
            <Calendar className="w-8 h-8 text-[var(--text-muted)] mx-auto opacity-70" />
            <h4 className="font-extrabold text-[var(--text-primary)] text-sm">
              {onlyToday ? `Kosong hari ${todayName}` : `Jadwal Semester ${selectedSmt} kosong`}
            </h4>
            <p className="text-[var(--text-muted)] text-xs">
              {onlyToday
                ? 'Matikan filter Hari Ini untuk melihat semua jadwal.'
                : 'Belum ada jadwal perkuliahan.'}
            </p>
            {onlyToday && (
              <button
                type="button"
                onClick={() => setOnlyToday(false)}
                className="btn-ghost px-3.5 py-1.5 text-xs mt-1"
              >
                Tampilkan Semua Hari
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {Object.entries(groupedByHari).map(([hari, items]) => {
              const isToday = hari === todayName;
              return (
                <div
                  key={hari}
                  className={`surface-subcard rounded-2xl overflow-hidden ${
                    isToday
                      ? 'ring-1 ring-[var(--accent-royal-border)] border-[var(--accent-royal-border)]'
                      : ''
                  }`}
                >
                  <div className="px-4 py-2.5 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-extrabold text-sm tracking-wide text-[var(--text-primary)]">
                        {hari}
                      </span>
                      <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full tabular-nums">
                        {items.length} Matkul
                      </span>
                    </div>
                    {isToday && (
                      <span className="badge-warning text-[10px] font-extrabold px-2.5 py-0.5 rounded-full uppercase">
                        Hari Ini
                      </span>
                    )}
                  </div>

                  <div className="bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
                    {items.map((item) => {
                      const statusBadge = getKelasStatusBadge(item.status_kelas);
                      const safeLinkCatatan = sanitizeHttpUrl(item.catatan_kelas);
                      const isLive = isClassLiveNow(item, todayName, nowMinutes);
                      const isNext = !isLive && item.id === nextUpcomingTodayId;

                      return (
                        <div
                          key={item.id}
                          className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between transition-colors duration-200 gap-3 ${
                            item.status_kelas === 'Diliburkan'
                              ? 'bg-rose-500/[0.06] dark:bg-rose-500/[0.10]'
                              : isLive
                              ? 'bg-emerald-500/[0.06] dark:bg-emerald-500/[0.10] border-l-[3px] border-l-[#059669] dark:border-l-[#34D399]'
                              : isNext
                              ? 'bg-[var(--accent-royal-soft)]/50 border-l-[3px] border-l-[var(--accent-royal)]'
                              : 'hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <div className="space-y-1.5 flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h4
                                className={`font-extrabold text-sm sm:text-base ${
                                  item.status_kelas === 'Diliburkan'
                                    ? 'line-through text-[var(--text-muted)]'
                                    : 'text-[var(--text-primary)]'
                                }`}
                              >
                                {item.matkul}
                              </h4>
                              {isLive && (
                                <span className="badge-success inline-flex items-center gap-1.5 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#059669] dark:bg-[#34D399] animate-pulse" />
                                  <span>Berlangsung</span>
                                </span>
                              )}
                              {isNext && (
                                <span className="badge-royal inline-flex items-center text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                                  Berikutnya
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
                              <span className="flex items-center gap-1">
                                <User className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                                {item.dosen || 'Belum ditentukan'}
                              </span>
                              <span className="badge-indigo text-[10.5px] font-bold px-2 py-0.5 rounded-md inline-flex items-center gap-1">
                                <MapPin className="w-3 h-3" />
                                <span>Ruang {item.ruang || '-'}</span>
                              </span>
                            </div>

                            {item.catatan_kelas && (
                              <div className="pt-0.5">
                                {safeLinkCatatan ? (
                                  <a
                                    href={safeLinkCatatan}
                                    target="_blank"
                                    rel="noopener noreferrer nofollow"
                                    className="btn-ghost text-xs px-2.5 py-1"
                                  >
                                    <ExternalLink className="w-3 h-3 text-[var(--accent-royal)]" />
                                    <span>Link Kelas</span>
                                  </a>
                                ) : (
                                  <p className="text-xs text-[var(--text-secondary)] bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-2.5 py-1 rounded-lg inline-block">
                                    Info: {item.catatan_kelas}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`text-xs font-bold px-2.5 py-1.5 rounded-xl inline-flex items-center justify-center gap-1 min-w-[88px] ${statusBadge.cls}`}
                            >
                              {statusBadge.icon}
                              <span>{statusBadge.label}</span>
                            </span>

                            <div className="pill-time px-3 py-1.5 rounded-xl font-bold text-xs whitespace-nowrap flex items-center gap-1.5">
                              <Clock className="w-3.5 h-3.5 shrink-0" />
                              <span>{item.jam}</span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}