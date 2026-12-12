import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  onPortalEvent,
  parsePembicaraList,
  readStorageJson,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  writeStorageJson,
} from '../utils/portalUtils';
import {
  Calendar,
  Check,
  Clock,
  Copy,
  ExternalLink,
  MapPin,
  Presentation,
  RefreshCw,
  User,
} from 'lucide-react';

const SEMINAR_CACHE_KEY = 'sifp013_seminar_beranda_v3';
const LEGACY_SEMINAR_CACHE_KEY = 'sifp013_seminar_beranda_v2';
const SEMINAR_EVENT_NAME = PORTAL_EVENTS.SEMINAR_UPDATED || 'sifp013-seminar-updated';
const SEMINAR_SELECT_COLUMNS =
  'id, judul, kategori, pembicara, lokasi, waktu_mulai, waktu_selesai, deskripsi, link_daftar, created_at';

function parseValidDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatJakartaTime(dateObj) {
  if (!dateObj) return '';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'Asia/Jakarta',
    }).format(dateObj);
  } catch {
    return '';
  }
}

function formatTimeRangeWib(mulaiIso, selesaiIso) {
  const start = parseValidDate(mulaiIso);
  const end = parseValidDate(selesaiIso);
  if (!start) return '';
  const startStr = formatJakartaTime(start);
  const endStr = end ? formatJakartaTime(end) : '';
  if (startStr && endStr && startStr !== endStr) {
    return `${startStr}–${endStr} WIB`;
  }
  return startStr ? `${startStr} WIB` : '';
}

function formatPembicaraSummary(rawPembicara) {
  const list = parsePembicaraList(rawPembicara);
  if (list.length === 0) return '';
  return list
    .map((item) => {
      const nama = sanitizePlainText(item.nama, { maxLen: 80 });
      const peran = sanitizePlainText(item.peran, { maxLen: 60 });
      if (!nama) return '';
      return peran ? `${nama} (${peran})` : nama;
    })
    .filter(Boolean)
    .join(', ');
}

function normalizeSeminarRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const rawId = row.id ?? row.seminar_id;
  if (rawId === null || rawId === undefined) return null;

  const startDate = parseValidDate(row.waktu_mulai || row.tanggal || row.date);
  const endDate = parseValidDate(row.waktu_selesai);
  const createdDate = parseValidDate(row.created_at);

  return {
    id: String(rawId).trim(),
    judul: sanitizePlainText(row.judul || 'Seminar Akademik', { maxLen: 180 }),
    kategori: sanitizePlainText(row.kategori || 'Seminar', { maxLen: 40 }) || 'Seminar',
    pembicara_text: formatPembicaraSummary(row.pembicara_text ?? row.pembicara),
    lokasi: sanitizePlainText(row.lokasi || 'Online / Aula', { maxLen: 120 }) || 'Online / Aula',
    waktu_mulai: startDate ? startDate.toISOString() : '',
    waktu_selesai: endDate ? endDate.toISOString() : '',
    deskripsi: sanitizePlainText(row.deskripsi || '', { maxLen: 260 }),
    link_daftar: sanitizeHttpUrl(row.link_daftar || '') || '',
    created_at: createdDate ? createdDate.toISOString() : '',
  };
}

function readSeminarCache() {
  removeStorageKey(LEGACY_SEMINAR_CACHE_KEY);
  const raw = readStorageJson(SEMINAR_CACHE_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeSeminarRow).filter(Boolean);
}

function writeSeminarCache(items) {
  const clean = (Array.isArray(items) ? items : [])
    .map(normalizeSeminarRow)
    .filter(Boolean);
  writeStorageJson(SEMINAR_CACHE_KEY, clean);
}

function getJakartaDateKey(dateObj) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: 'Asia/Jakarta',
    }).format(dateObj);
  } catch {
    return '';
  }
}

function getSeminarBadge(mulaiIso, selesaiIso, nowTs) {
  const start = parseValidDate(mulaiIso);
  if (!start) return { label: 'Terjadwal', tone: 'neutral', formatted: '-' };

  const end = parseValidDate(selesaiIso);
  const formatted = new Intl.DateTimeFormat('id-ID', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    timeZone: 'Asia/Jakarta',
  }).format(start);

  const startMs = start.getTime();
  const endMs = end && end.getTime() > startMs ? end.getTime() : startMs + 2 * 3600000;

  if (nowTs >= startMs && nowTs <= endMs) {
    return { label: 'Berlangsung', tone: 'live', formatted };
  }

  if (nowTs > endMs) {
    return { label: 'Selesai', tone: 'past', formatted };
  }

  const nowDate = new Date(nowTs);
  const todayKey = getJakartaDateKey(nowDate);
  const targetKey = getJakartaDateKey(start);

  if (todayKey && targetKey && todayKey === targetKey) {
    return { label: 'Hari Ini', tone: 'today', formatted };
  }

  const diffDays = Math.ceil((startMs - nowTs) / 86400000);
  if (diffDays <= 1) {
    return { label: 'Besok', tone: 'soon', formatted };
  }
  if (diffDays <= 3) {
    return { label: `H-${diffDays}`, tone: 'soon', formatted };
  }
  return { label: `H-${diffDays}`, tone: 'neutral', formatted };
}

export default function SeminarBerandaWidget({ showAlert: propShowAlert = null, onOpenAll }) {
  const portalCtx = usePortalData();
  const showAlert = propShowAlert || portalCtx?.showAlert || null;

  const [seminars, setSeminars] = useState(() => readSeminarCache());
  const [loading, setLoading] = useState(
    () => readSeminarCache().length === 0 && isSupabaseConfigured
  );
  const [refreshing, setRefreshing] = useState(false);
  const [copiedId, setCopiedId] = useState('');
  const [nowTimestamp, setNowTimestamp] = useState(() => Date.now());

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const lastFetchRef = useRef(0);
  const copyTimerRef = useRef(null);
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNowTimestamp(Date.now());
    };
    const intervalId = window.setInterval(tick, 60000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const fetchSeminars = useCallback(async (isManual = false) => {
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
      const { data, error } = await supabase
        .from('seminar_workshop')
        .select(SEMINAR_SELECT_COLUMNS)
        .order('waktu_mulai', { ascending: true });

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      if (!error && Array.isArray(data)) {
        const normalized = data.map(normalizeSeminarRow).filter(Boolean);
        setSeminars(normalized);
        writeSeminarCache(normalized);
      }
    } catch {
      // Pertahankan cache terakhir saat offline atau gangguan jaringan
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchSeminars(false);

    const debouncedFetch = createDebouncedFn(() => {
      fetchSeminars(false);
    }, 300);

    const setupChannel = () => {
      if (!isSupabaseConfigured) return null;
      return supabase
        .channel(`public-seminar-widget-${Date.now()}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'seminar_workshop' },
          debouncedFetch
        )
        .subscribe();
    };

    let channel = setupChannel();
    const unsubSeminarEvent = onPortalEvent(SEMINAR_EVENT_NAME, debouncedFetch);
    const unsubKegiatanEvent = onPortalEvent(PORTAL_EVENTS.KEGIATAN_UPDATED, debouncedFetch);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 15000) {
        fetchSeminars(false);
        if (channel) {
          supabase.removeChannel(channel);
          channel = setupChannel();
        }
      }
    };

    const handleStorageSync = (e) => {
      if (e.key === SEMINAR_CACHE_KEY && isMountedRef.current) {
        setSeminars(readSeminarCache());
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      debouncedFetch.cancel();
      unsubSeminarEvent();
      unsubKegiatanEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [fetchSeminars]);

  const upcomingSeminars = useMemo(() => {
    return seminars
      .filter((item) => {
        const start = parseValidDate(item.waktu_mulai);
        const end = parseValidDate(item.waktu_selesai);
        if (!start) return true;
        const endMs =
          end && end.getTime() > start.getTime()
            ? end.getTime()
            : start.getTime() + 2 * 3600000;
        return endMs >= nowTimestamp;
      })
      .sort((a, b) => {
        const aTime = parseValidDate(a.waktu_mulai)?.getTime() ?? Number.POSITIVE_INFINITY;
        const bTime = parseValidDate(b.waktu_mulai)?.getTime() ?? Number.POSITIVE_INFINITY;
        return aTime - bTime;
      })
      .slice(0, 3);
  }, [seminars, nowTimestamp]);

  const handleCopyInfo = useCallback(
    async (item) => {
      const badge = getSeminarBadge(item.waktu_mulai, item.waktu_selesai, nowTimestamp);
      const jamRange = formatTimeRangeWib(item.waktu_mulai, item.waktu_selesai);
      const lines = [`*INFO ${item.kategori.toUpperCase()}: ${item.judul}*`];
      if (item.pembicara_text) lines.push(`Pembicara: ${item.pembicara_text}`);
      lines.push(`Tanggal: ${badge.formatted}${jamRange ? ` (${jamRange})` : ''}`);
      lines.push(`Lokasi: ${item.lokasi}`);
      if (item.link_daftar) lines.push(`Daftar: ${item.link_daftar}`);

      const ok = await copyToClipboard(lines.join('\n'));
      if (!ok) {
        showAlert?.('Gagal menyalin.', 'error');
        return;
      }

      setCopiedId(item.id);
      showAlert?.('Info seminar tersalin.', 'sukses');
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setCopiedId('');
      }, 2000);
    },
    [nowTimestamp, showAlert]
  );

  if (!loading && upcomingSeminars.length === 0) {
    return null;
  }

  return (
    <section className="card-elevated rounded-2xl p-5 border border-[#E2DFD7] bg-white space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-[#EFECE6] text-[#181C24] border border-[#E2DFD7]">
            <Presentation className="w-4 h-4 text-[#C28B34]" />
          </div>
          <h3 className="text-base font-extrabold text-[#181C24]">Agenda Seminar</h3>
        </div>

        <div className="flex items-center gap-1.5">
          {typeof onOpenAll === 'function' && (
            <button
              type="button"
              onClick={onOpenAll}
              className="px-3 py-1 rounded-full text-xs font-bold bg-[#EFECE6] hover:bg-[#181C24] text-[#181C24] hover:text-white border border-[#E2DFD7] transition cursor-pointer"
            >
              Semua
            </button>
          )}

          <button
            type="button"
            onClick={() => fetchSeminars(true)}
            disabled={refreshing}
            aria-label="Muat ulang agenda seminar"
            className="p-1.5 rounded-full bg-[#EFECE6] hover:bg-[#E2DFD7] text-[#181C24] border border-[#E2DFD7] transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2.5 animate-pulse" aria-hidden="true">
          {[1, 2].map((n) => (
            <div key={n} className="h-24 rounded-xl bg-[#EFECE6]/70 border border-[#E2DFD7]" />
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          {upcomingSeminars.map((item) => {
            const badge = getSeminarBadge(item.waktu_mulai, item.waktu_selesai, nowTimestamp);
            const jamRange = formatTimeRangeWib(item.waktu_mulai, item.waktu_selesai);
            const badgeCls =
              badge.tone === 'live'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : badge.tone === 'today'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : badge.tone === 'soon'
                ? 'bg-[#FDF8EE] text-[#8A5E1B] border-[#E8D4AE]'
                : badge.tone === 'past'
                ? 'bg-[#EFECE6] text-[#767C89] border-[#E2DFD7]'
                : 'bg-white text-[#4A505C] border-[#E2DFD7]';

            return (
              <article
                key={item.id}
                className="p-4 rounded-xl bg-[#EFECE6]/45 border border-[#E2DFD7] hover:border-[#C28B34]/70 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-md bg-[#181C24] text-[#E8C584]">
                      {item.kategori}
                    </span>
                  </div>

                  <h4 className="font-extrabold text-sm text-[#181C24] leading-snug">
                    {item.judul}
                  </h4>

                  {item.deskripsi && (
                    <p className="text-[11.5px] text-[#4A505C] line-clamp-2 leading-relaxed">
                      {item.deskripsi}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#4A505C]">
                    {item.pembicara_text && (
                      <span className="inline-flex items-center gap-1 min-w-0">
                        <User className="w-3.5 h-3.5 text-[#767C89] shrink-0" />
                        <span className="truncate">{item.pembicara_text}</span>
                      </span>
                    )}

                    <span className="inline-flex items-center gap-1 font-semibold text-[#181C24]">
                      <Calendar className="w-3.5 h-3.5 text-[#C28B34] shrink-0" />
                      <span>{badge.formatted}</span>
                    </span>

                    {jamRange && (
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Clock className="w-3.5 h-3.5 text-[#767C89] shrink-0" />
                        <span>{jamRange}</span>
                      </span>
                    )}

                    <span className="inline-flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-[#767C89] shrink-0" />
                      <span>{item.lokasi}</span>
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`text-xs font-extrabold px-2.5 py-1.5 rounded-lg border whitespace-nowrap inline-flex items-center gap-1.5 tabular-nums ${badgeCls}`}
                  >
                    {badge.tone === 'live' && (
                      <span className="w-1.5 h-1.5 rounded-full bg-white animate-ping" />
                    )}
                    <span>{badge.label}</span>
                  </span>

                  <button
                    type="button"
                    onClick={() => handleCopyInfo(item)}
                    aria-label="Salin info seminar"
                    className="p-2 rounded-lg bg-white hover:bg-[#EFECE6] text-[#181C24] border border-[#E2DFD7] transition cursor-pointer"
                  >
                    {copiedId === item.id ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-[#4A505C]" />
                    )}
                  </button>

                  {item.link_daftar && (
                    <a
                      href={item.link_daftar}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="px-3 py-1.5 rounded-lg bg-[#181C24] hover:bg-[#2B313E] text-white text-xs font-bold inline-flex items-center gap-1.5 transition whitespace-nowrap"
                    >
                      <span>Daftar</span>
                      <ExternalLink className="w-3 h-3 text-[#E8C584]" />
                    </a>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}