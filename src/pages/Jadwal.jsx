import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  withTransientRetry,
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
  Image as ImageIcon,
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
        cls: 'bg-[var(--surface-sub)] text-[var(--text-secondary)] border border-[var(--border-widget)]',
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

function formatDurationMinutes(totalMins) {
  const mins = Math.max(1, Math.round(totalMins));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}j ${m}m` : `${h}j`;
}

function getLiveClassRemaining(item, todayName, nowMinutes) {
  if (!item || item.hari !== todayName || item.status_kelas === 'Diliburkan') return null;
  const range = parseTimeRange(item.jam);
  if (!range) return null;
  const startMinutes = range.startH * 60 + range.startM;
  const endMinutes = range.endH * 60 + range.endM;
  if (nowMinutes >= startMinutes && nowMinutes < endMinutes) {
    return endMinutes - nowMinutes;
  }
  return null;
}

function formatIcsDateTime(dateObj, hours, minutes) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}00`;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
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

  // Pembaruan jam berjalan tiap 1 menit (jeda saat tab tersembunyi)
  useEffect(() => {
    const syncClock = () => {
      if (!document.hidden) {
        setNowTimestamp(Date.now());
      }
    };
    const intervalId = window.setInterval(syncClock, 60000);
    document.addEventListener('visibilitychange', syncClock, { passive: true });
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
          withTransientRetry(() =>
            supabase.from('pengaturan').select('data').eq('id', 'semester_jadwal').maybeSingle()
          ),
          withTransientRetry(() =>
            supabase.from('jadwal_kuliah').select(JADWAL_SELECT_COLUMNS)
          ),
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

    document.addEventListener('visibilitychange', handleResume, { passive: true });
    window.addEventListener('pageshow', handleResume, { passive: true });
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

  const nextUpcomingInfo = useMemo(() => {
    for (let i = 0; i < jadwalFiltered.length; i += 1) {
      const item = jadwalFiltered[i];
      if (item.hari !== todayName || item.status_kelas === 'Diliburkan') continue;
      const range = parseTimeRange(item.jam);
      if (!range) continue;
      const startMinutes = range.startH * 60 + range.startM;
      if (startMinutes > nowMinutes) {
        return { id: item.id, startsInMins: startMinutes - nowMinutes };
      }
    }
    return { id: null, startsInMins: 0 };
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
    }, 2000);
  }, [groupedByHari, selectedSmt, showAlert]);

  const handleExportPng = useCallback(() => {
    const entries = Object.entries(groupedByHari);
    if (entries.length === 0) return;

    const kodeKelas = `${String(selectedSmt).padStart(2, '0')}SIFP013`;
    const width = 1040;
    const pad = 44;
    const headerH = 136;
    const dayHeaderH = 44;
    const itemH = 66;
    const dayGap = 22;

    const totalBodyH = entries.reduce(
      (sum, [, items]) => sum + dayHeaderH + items.length * itemH + dayGap,
      0
    );
    const height = headerH + pad + totalBodyH + 36;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      showAlert?.('Gagal membuat gambar PNG.', 'error');
      return;
    }

    ctx.fillStyle = '#050914';
    ctx.fillRect(0, 0, width, height);

    const hdrGrad = ctx.createLinearGradient(0, 0, width, headerH);
    hdrGrad.addColorStop(0, '#090E17');
    hdrGrad.addColorStop(0.55, '#0F172A');
    hdrGrad.addColorStop(1, '#1E3A8A');
    ctx.fillStyle = hdrGrad;
    ctx.fillRect(0, 0, width, headerH);

    const barGrad = ctx.createLinearGradient(0, 0, width, 0);
    barGrad.addColorStop(0, '#2563EB');
    barGrad.addColorStop(0.5, '#3B82F6');
    barGrad.addColorStop(1, '#38BDF8');
    ctx.fillStyle = barGrad;
    ctx.fillRect(0, 0, width, 6);

    ctx.fillStyle = '#38BDF8';
    ctx.font = '800 18px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`PORTAL ${kodeKelas} • SI UNPAM`, pad, 46);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 32px system-ui, -apple-system, sans-serif';
    ctx.fillText(
      onlyToday ? `Jadwal Kuliah • ${todayName}` : `Jadwal Kuliah Semester ${selectedSmt}`,
      pad,
      92
    );

    let curY = headerH + pad;
    entries.forEach(([hari, items]) => {
      const boxH = dayHeaderH + items.length * itemH;
      drawRoundedRect(ctx, pad, curY, width - pad * 2, boxH, 16);
      ctx.fillStyle = '#0F172A';
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#16223A';
      drawRoundedRect(ctx, pad + 1, curY + 1, width - pad * 2 - 2, dayHeaderH - 2, 14);
      ctx.fill();

      ctx.fillStyle = '#38BDF8';
      ctx.font = '800 17px system-ui, -apple-system, sans-serif';
      ctx.fillText(hari.toUpperCase(), pad + 20, curY + 28);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#94A3B8';
      ctx.font = '700 14px system-ui, -apple-system, sans-serif';
      ctx.fillText(`${items.length} Matkul`, width - pad - 20, curY + 28);
      ctx.textAlign = 'left';

      items.forEach((it, idx) => {
        const y = curY + dayHeaderH + idx * itemH;
        if (idx > 0) {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
          ctx.beginPath();
          ctx.moveTo(pad + 16, y);
          ctx.lineTo(width - pad - 16, y);
          ctx.stroke();
        }

        const isCancelled = it.status_kelas === 'Diliburkan';
        ctx.fillStyle = isCancelled ? '#94A3B8' : '#F8FAFC';
        ctx.font = '800 17px system-ui, -apple-system, sans-serif';
        ctx.fillText(String(it.matkul || '').slice(0, 46), pad + 20, y + 28);

        ctx.fillStyle = '#94A3B8';
        ctx.font = '600 14px system-ui, -apple-system, sans-serif';
        ctx.fillText(
          `${it.dosen || 'Belum ditentukan'} • Ruang ${it.ruang || '-'}`,
          pad + 20,
          y + 50
        );

        ctx.textAlign = 'right';
        ctx.fillStyle =
          it.status_kelas === 'Diliburkan'
            ? '#FB7185'
            : it.status_kelas === 'Online'
            ? '#38BDF8'
            : '#93C5FD';
        ctx.font = '700 15px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(
          `${it.jam || '-'}  [${it.status_kelas || 'Offline'}]`,
          width - pad - 20,
          y + 38
        );
        ctx.textAlign = 'left';
      });

      curY += boxH + dayGap;
    });

    ctx.fillStyle = '#64748B';
    ctx.font = '600 13px system-ui, -apple-system, sans-serif';
    ctx.fillText(`Portal ${kodeKelas} • Dicetak dari web`, pad, height - 18);

    const link = document.createElement('a');
    link.download = `Jadwal-${kodeKelas}-SMT${selectedSmt}.png`;
    link.href = canvas.toDataURL('image/png');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showAlert?.('PNG jadwal diunduh.', 'sukses');
  }, [groupedByHari, selectedSmt, onlyToday, todayName, showAlert]);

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
    <div className="surface-widget rounded-2xl overflow-hidden animate-fade-in">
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
            <div className="flex items-center gap-2">
              <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] tracking-tight">
                Jadwal
              </h2>
              <span className="badge-indigo text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full tabular-nums">
                SMT {selectedSmt}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {todayCount > 0 && (
              <button
                type="button"
                aria-pressed={onlyToday}
                onClick={() => setOnlyToday((prev) => !prev)}
                className={`px-3 py-2 rounded-xl text-xs font-bold transition-colors duration-150 active:scale-95 inline-flex items-center gap-1.5 cursor-pointer ${
                  onlyToday ? 'btn-warning' : 'badge-warning'
                }`}
              >
                <span className="tabular-nums">Hari Ini ({todayCount})</span>
              </button>
            )}

            {Object.keys(groupedByHari).length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleExportPng}
                  title="Unduh gambar jadwal PNG"
                  className="btn-ghost px-3 py-2 text-xs"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                  <span>PNG</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportIcs}
                  title="Ekspor kalender .ics"
                  className="btn-ghost px-3 py-2 text-xs"
                >
                  <CalendarPlus className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                  <span>.ics</span>
                </button>

                <button
                  type="button"
                  onClick={handleCopyWhatsApp}
                  className={`${copied ? 'btn-success' : 'btn-primary tactile-btn'} px-3.5 py-2 text-xs`}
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
              aria-label="Segarkan jadwal"
              title="Segarkan jadwal"
              className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 ${refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''}`}
              />
            </button>
          </div>
        </div>

        {/* Pilih Semester */}
        <div className="pb-2 border-b border-[var(--border-widget)] overflow-x-auto no-scrollbar">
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
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--accent-royal)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Semester {smt}
                </button>
              );
            })}
          </div>
        </div>

        <span className="sr-only" aria-live="polite">
          {jadwalFiltered.length} jadwal kuliah ditampilkan
        </span>

        {/* Daftar Jadwal */}
        {loading ? (
          <div className="space-y-3" aria-hidden="true">
            {[1, 2, 3].map((n) => (
              <div key={n} className="surface-sub rounded-2xl p-4 space-y-3">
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
          <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center space-y-3">
            <div className="w-12 h-12 clay-icon badge-info flex items-center justify-center mx-auto">
              <Calendar className="w-6 h-6" />
            </div>
            <h4 className="font-extrabold text-[var(--text-primary)] text-sm">
              {onlyToday ? `Kosong hari ${todayName}.` : 'Jadwal kosong.'}
            </h4>
            {onlyToday && (
              <button
                type="button"
                onClick={() => setOnlyToday(false)}
                className="btn-ghost px-3.5 py-1.5 text-xs"
              >
                Semua Hari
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
                  className={`surface-sub rounded-2xl overflow-hidden ${
                    isToday ? 'border-[var(--accent-royal)]' : ''
                  }`}
                >
                  <div className="px-4 py-2.5 bg-[var(--surface-sub)] border-b border-[var(--border-widget)] flex items-center justify-between gap-2">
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

                  <div className="bg-transparent divide-y divide-[var(--border-widget)]">
                    {items.map((item) => {
                      const statusBadge = getKelasStatusBadge(item.status_kelas);
                      const safeLinkCatatan = sanitizeHttpUrl(item.catatan_kelas);
                      const liveRemainingMins = getLiveClassRemaining(item, todayName, nowMinutes);
                      const isLive = liveRemainingMins !== null;
                      const isNext = !isLive && item.id === nextUpcomingInfo.id;

                      return (
                        <div
                          key={item.id}
                          className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between transition-colors duration-150 gap-3 ${
                            item.status_kelas === 'Diliburkan'
                              ? 'bg-[var(--status-danger-bg)]'
                              : isLive
                              ? 'bg-[var(--status-success-bg)] border-l-[3px] border-l-[var(--status-success-text)]'
                              : isNext
                              ? 'bg-[var(--accent-royal-soft)] border-l-[3px] border-l-[var(--accent-royal)]'
                              : 'hover:bg-[var(--surface-widget)]'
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
                                <span className="badge-success inline-flex items-center gap-1.5 text-[10px] font-extrabold px-2 py-0.5 rounded-full tabular-nums">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-success-text)]" />
                                  <span>Berlangsung • sisa {formatDurationMinutes(liveRemainingMins)}</span>
                                </span>
                              )}
                              {isNext && (
                                <span className="badge-royal inline-flex items-center text-[10px] font-extrabold px-2 py-0.5 rounded-full tabular-nums">
                                  Berikutnya • {formatDurationMinutes(nextUpcomingInfo.startsInMins)} lagi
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
                                  <p className="text-xs text-[var(--text-secondary)] bg-[var(--surface-sub)] border border-[var(--border-widget)] px-2.5 py-1 rounded-lg inline-block">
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