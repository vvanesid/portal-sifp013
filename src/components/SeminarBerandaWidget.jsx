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
  ArrowRight,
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
const STRICT_MODE_JOIN_DELAY_MS = 60;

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

    let cancelled = false;
    let channel = null;

    const setupChannel = () => {
      if (!isSupabaseConfigured || cancelled || !isMountedRef.current) return null;
      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      return supabase
        .channel(`public-seminar-widget-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'seminar_workshop' },
          debouncedFetch
        )
        .subscribe();
    };

    const joinTimer = window.setTimeout(() => {
      channel = setupChannel();
    }, STRICT_MODE_JOIN_DELAY_MS);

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
      cancelled = true;
      window.clearTimeout(joinTimer);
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
    <section className="surface-card rounded-2xl p-5 sm:p-6 space-y-4 animate-fade-in">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
            <Presentation className="w-5 h-5" />
          </div>
          <h3 className="text-base font-extrabold text-[var(--text-primary)] truncate">
            Agenda Seminar
          </h3>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {typeof onOpenAll === 'function' && (
            <button
              type="button"
              onClick={onOpenAll}
              className="group inline-flex items-center gap-1 text-xs font-bold text-[var(--accent-royal)] hover:underline px-2 py-1.5 rounded-lg hover:bg-[var(--accent-royal-soft)] transition-colors duration-200 cursor-pointer"
            >
              <span>Semua</span>
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </button>
          )}

          <button
            type="button"
            onClick={() => fetchSeminars(true)}
            disabled={refreshing}
            aria-label="Muat ulang agenda seminar"
            title="Muat ulang agenda seminar"
            className="w-8 h-8 rounded-full bg-transparent hover:bg-[var(--bg-muted)] border border-transparent hover:border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-all duration-200 active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''
              }`}
            />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-3" aria-hidden="true">
          {[1, 2].map((n) => (
            <div key={n} className="surface-subcard p-4 rounded-xl space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="h-4 w-16 rounded-full skeleton-shimmer" />
                <div className="h-4 w-20 rounded-full skeleton-shimmer" />
              </div>
              <div className="h-4 w-4/5 rounded skeleton-shimmer" />
              <div className="h-3 w-2/3 rounded skeleton-shimmer" />
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          {upcomingSeminars.map((item, idx) => {
            const badge = getSeminarBadge(item.waktu_mulai, item.waktu_selesai, nowTimestamp);
            const jamRange = formatTimeRangeWib(item.waktu_mulai, item.waktu_selesai);
            const isLive = badge.tone === 'live';
            const badgeCls =
              isLive || badge.tone === 'today'
                ? 'badge-success'
                : badge.tone === 'soon'
                ? 'badge-warning'
                : badge.tone === 'past'
                ? 'bg-[var(--bg-muted)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                : 'badge-royal';

            return (
              <article
                key={item.id}
                style={{ animationDelay: `${Math.min(idx, 5) * 35}ms` }}
                className={`animate-card-enter surface-subcard p-4 rounded-xl transition-all duration-200 hover:-translate-y-0.5 hover:shadow-xs flex flex-col gap-3 ${
                  isLive
                    ? 'border-emerald-500/45 border-l-[3px] border-l-[#059669] dark:border-l-[#34D399]'
                    : 'hover:border-[var(--accent-royal-border)]'
                }`}
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="badge-indigo text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full">
                      {item.kategori}
                    </span>

                    <span
                      className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full whitespace-nowrap inline-flex items-center gap-1.5 tabular-nums ${badgeCls}`}
                    >
                      {isLive && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[#059669] dark:bg-[#34D399] animate-pulse" />
                      )}
                      <span>{badge.label}</span>
                    </span>
                  </div>

                  <h4 className="font-extrabold text-sm text-[var(--text-primary)] leading-snug">
                    {item.judul}
                  </h4>

                  {item.deskripsi && (
                    <p className="text-[11.5px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                      {item.deskripsi}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)] pt-1">
                    {item.pembicara_text && (
                      <span className="inline-flex items-center gap-1 min-w-0">
                        <User className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        <span className="truncate">{item.pembicara_text}</span>
                      </span>
                    )}

                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                      <Calendar className="w-3.5 h-3.5 text-[var(--accent-cyan)] shrink-0" />
                      <span>{badge.formatted}</span>
                    </span>

                    {jamRange && (
                      <span className="pill-time text-[11px] font-bold px-2 py-0.5 rounded-lg inline-flex items-center gap-1">
                        <Clock className="w-3 h-3 shrink-0" />
                        <span>{jamRange}</span>
                      </span>
                    )}

                    <span className="badge-indigo text-[10.5px] font-bold px-2 py-0.5 rounded-md inline-flex items-center gap-1">
                      <MapPin className="w-3 h-3 shrink-0" />
                      <span>{item.lokasi}</span>
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => handleCopyInfo(item)}
                    aria-label="Salin info seminar"
                    className={`${
                      copiedId === item.id ? 'btn-success' : 'btn-ghost'
                    } px-2.5 py-1.5 text-xs`}
                  >
                    {copiedId === item.id ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Tersalin</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                        <span>Salin</span>
                      </>
                    )}
                  </button>

                  {item.link_daftar && (
                    <a
                      href={item.link_daftar}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="btn-primary px-3 py-1.5 text-xs whitespace-nowrap"
                    >
                      <span>Daftar</span>
                      <ExternalLink className="w-3 h-3" />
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