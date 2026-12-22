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
  withTransientRetry,
  writeStorageJson,
} from '../utils/portalUtils';
import {
  ArrowRight,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  ExternalLink,
  MapPin,
  Presentation,
  RefreshCw,
  Share2,
  Sparkles,
  User,
} from 'lucide-react';

const SEMINAR_CACHE_KEY = 'sifp013_seminar_beranda_v3';
const LEGACY_SEMINAR_CACHE_KEY = 'sifp013_seminar_beranda_v2';
const HAPTIC_PREF_KEY = 'sifp013_haptic_enabled';
const SEMINAR_EVENT_NAME = PORTAL_EVENTS.SEMINAR_UPDATED || 'sifp013-seminar-updated';
const SEMINAR_SELECT_COLUMNS =
  'id, judul, kategori, pembicara, lokasi, waktu_mulai, waktu_selesai, deskripsi, link_daftar, created_at';
const STRICT_MODE_JOIN_DELAY_MS = 60;
const BENEFIT_KEYWORD_RE =
  /(sertifikat|e-sertifikat|kak|poin|skpi|doorprize|gratis|free|snack|konsumsi|modul|materi|networking|relasi|merchandise|hadiah)/i;

function triggerSafeHaptic(duration = 10) {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (typeof navigator.vibrate !== 'function') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  try {
    const saved = window.localStorage.getItem(HAPTIC_PREF_KEY);
    if (saved === 'false') return;
    navigator.vibrate(duration);
  } catch {
    // Abaikan jika browser membatasi akses vibrate/storage
  }
}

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

function extractBenefitChips(deskripsi) {
  const clean = sanitizePlainText(deskripsi || '', { maxLen: 260 });
  if (!clean) return { chips: [], remainingText: '' };

  const segments = clean
    .split(/[•|,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length >= 2) {
    const chips = [];
    const rest = [];
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (seg.length <= 28 && BENEFIT_KEYWORD_RE.test(seg) && chips.length < 4) {
        chips.push(seg);
      } else {
        rest.push(seg);
      }
    }
    if (chips.length > 0) {
      return { chips, remainingText: rest.join(' • ') };
    }
  }

  return { chips: [], remainingText: clean };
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
  if (!start) return { label: 'Terjadwal', tone: 'far', formatted: '-' };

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
    return { label: 'Hari Ini', tone: 'urgent', formatted };
  }

  const diffDays = Math.ceil((startMs - nowTs) / 86400000);
  if (diffDays <= 1) {
    return { label: 'H-1', tone: 'urgent', formatted };
  }
  if (diffDays <= 7) {
    return { label: `H-${diffDays}`, tone: 'soon', formatted };
  }
  return { label: `H-${diffDays}`, tone: 'far', formatted };
}

export default function SeminarBerandaWidget({
  showAlert: propShowAlert = null,
  onOpenAll,
  onHasItemsChange = null,
}) {
  const portalCtx = usePortalData();
  const showAlert = propShowAlert || portalCtx?.showAlert || null;

  const [seminars, setSeminars] = useState(() => readSeminarCache());
  const [loading, setLoading] = useState(
    () => readSeminarCache().length === 0 && isSupabaseConfigured
  );
  const [refreshing, setRefreshing] = useState(false);
  const [copiedId, setCopiedId] = useState('');
  const [expandedSpeakers, setExpandedSpeakers] = useState(() => ({}));
  const [nowTimestamp, setNowTimestamp] = useState(() => Date.now());
  const [activeSlide, setActiveSlide] = useState(0);
  const [slideDir, setSlideDir] = useState('right');

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const lastFetchRef = useRef(0);
  const copyTimerRef = useRef(null);
  const swipeStartRef = useRef({ x: null, y: null, dragging: false });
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
    document.addEventListener('visibilitychange', tick, { passive: true });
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
      const { data, error } = await withTransientRetry(() =>
        supabase
          .from('seminar_workshop')
          .select(SEMINAR_SELECT_COLUMNS)
          .order('waktu_mulai', { ascending: true })
      );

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

    document.addEventListener('visibilitychange', handleResume, { passive: true });
    window.addEventListener('pageshow', handleResume, { passive: true });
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
      .slice(0, 5);
  }, [seminars, nowTimestamp]);

  const hasVisibleSeminarItems = loading || upcomingSeminars.length > 0;
  const safeSlideIndex =
    upcomingSeminars.length > 0 ? Math.min(activeSlide, upcomingSeminars.length - 1) : 0;
  const hasStack = upcomingSeminars.length > 1;

  useEffect(() => {
    if (activeSlide !== safeSlideIndex) {
      setActiveSlide(safeSlideIndex);
    }
  }, [activeSlide, safeSlideIndex]);

  useEffect(() => {
    if (typeof onHasItemsChange === 'function') {
      onHasItemsChange(hasVisibleSeminarItems);
    }
  }, [hasVisibleSeminarItems, onHasItemsChange]);

  const goSlide = useCallback(
    (nextIdx) => {
      if (upcomingSeminars.length <= 1) return;
      const total = upcomingSeminars.length;
      const resolved = (nextIdx + total) % total;
      setSlideDir(nextIdx >= safeSlideIndex ? 'right' : 'left');
      setActiveSlide(resolved);
    },
    [upcomingSeminars.length, safeSlideIndex]
  );

  const handleTouchStart = (e) => {
    if (!hasStack || e.touches.length !== 1) return;
    swipeStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      dragging: true,
    };
  };

  const handleTouchEnd = (e) => {
    if (!swipeStartRef.current.dragging || !hasStack) return;
    const endX = e.changedTouches[0]?.clientX ?? swipeStartRef.current.x;
    const endY = e.changedTouches[0]?.clientY ?? swipeStartRef.current.y;
    const dx = endX - swipeStartRef.current.x;
    const dy = endY - swipeStartRef.current.y;
    swipeStartRef.current = { x: null, y: null, dragging: false };

    if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      triggerSafeHaptic(8);
      if (dx < 0) {
        goSlide(safeSlideIndex + 1);
      } else {
        goSlide(safeSlideIndex - 1);
      }
    }
  };

  const handleToggleSpeaker = useCallback((id) => {
    setExpandedSpeakers((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  }, []);

  const handleShareOrCopyInfo = useCallback(
    async (item) => {
      triggerSafeHaptic(10);
      const badge = getSeminarBadge(item.waktu_mulai, item.waktu_selesai, nowTimestamp);
      const jamRange = formatTimeRangeWib(item.waktu_mulai, item.waktu_selesai);
      const lines = [`*INFO ${item.kategori.toUpperCase()}: ${item.judul}*`];
      if (item.pembicara_text) lines.push(`Pembicara: ${item.pembicara_text}`);
      lines.push(`Tanggal: ${badge.formatted}${jamRange ? ` (${jamRange})` : ''}`);
      lines.push(`Lokasi: ${item.lokasi}`);
      if (item.link_daftar) lines.push(`Daftar: ${item.link_daftar}`);

      const shareText = lines.join('\n');
      const shareUrl = item.link_daftar || (typeof window !== 'undefined' ? window.location.origin : '');

      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share({
            title: `${item.kategori}: ${item.judul}`,
            text: shareText,
            ...(shareUrl ? { url: shareUrl } : {}),
          });
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') {
            return;
          }
          // Lanjut ke fallback salin clipboard bila Web Share gagal
        }
      }

      const ok = await copyToClipboard(shareText);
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

  const activeItem = upcomingSeminars[safeSlideIndex] || null;

  return (
    <section className="surface-widget rounded-2xl p-4 sm:p-6 space-y-4 animate-fade-in">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
            <Presentation className="w-5 h-5" />
          </div>
          <div className="flex items-center gap-1.5 min-w-0">
            <h3 className="text-base font-extrabold text-[var(--text-primary)] truncate">
              Seminar
            </h3>
            {hasStack && (
              <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full tabular-nums shrink-0">
                {safeSlideIndex + 1}/{upcomingSeminars.length}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {hasStack && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => goSlide(safeSlideIndex - 1)}
                aria-label="Seminar sebelumnya"
                className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => goSlide(safeSlideIndex + 1)}
                aria-label="Seminar berikutnya"
                className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {typeof onOpenAll === 'function' && (
            <button
              type="button"
              onClick={onOpenAll}
              className="group inline-flex items-center gap-1 min-h-[40px] text-xs font-bold text-[var(--accent-royal)] hover:underline px-2.5 py-1.5 rounded-lg hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer"
            >
              <span>Semua</span>
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </button>
          )}

          <button
            type="button"
            onClick={() => fetchSeminars(true)}
            disabled={refreshing}
            aria-label="Segarkan agenda seminar"
            title="Segarkan agenda seminar"
            className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 ${refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''}`}
            />
          </button>
        </div>
      </div>

      {activeItem && (
        <span className="sr-only" aria-live="polite">
          Seminar {safeSlideIndex + 1} dari {upcomingSeminars.length}: {activeItem.judul}
        </span>
      )}

      {loading ? (
        <div className="space-y-3" aria-hidden="true">
          <div className="surface-sub p-4 rounded-xl space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="h-4 w-16 rounded-full skeleton-shimmer" />
              <div className="h-4 w-20 rounded-full skeleton-shimmer" />
            </div>
            <div className="h-4 w-4/5 rounded skeleton-shimmer" />
            <div className="h-3 w-2/3 rounded skeleton-shimmer" />
          </div>
        </div>
      ) : activeItem ? (
        <div
          className="relative"
          style={{ touchAction: 'pan-y' }}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          {hasStack && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-3 -bottom-2 h-6 rounded-b-xl bg-[var(--surface-sub)] border border-[var(--border-widget)] opacity-70 scale-[0.97]"
            />
          )}

          {(() => {
            const badge = getSeminarBadge(
              activeItem.waktu_mulai,
              activeItem.waktu_selesai,
              nowTimestamp
            );
            const jamRange = formatTimeRangeWib(
              activeItem.waktu_mulai,
              activeItem.waktu_selesai
            );
            const isLive = badge.tone === 'live';
            const isUrgent = badge.tone === 'urgent';
            const badgeCls = isLive
              ? 'badge-success'
              : isUrgent
              ? 'badge-danger badge-urgent-pulse'
              : badge.tone === 'soon'
              ? 'badge-warning'
              : badge.tone === 'past'
              ? 'bg-[var(--bg-muted)] text-[var(--text-muted)] border border-[var(--border-widget)]'
              : 'badge-royal';

            const { chips: benefitChips, remainingText } = extractBenefitChips(
              activeItem.deskripsi
            );
            const isLongSpeaker = activeItem.pembicara_text.length > 42;
            const isSpeakerExpanded = Boolean(expandedSpeakers[activeItem.id]);

            return (
              <article
                key={activeItem.id}
                className={`relative z-10 surface-sub p-4 rounded-xl overflow-hidden flex flex-col gap-3 transition-colors duration-150 ${
                  slideDir === 'right' ? 'animate-slide-in-right' : 'animate-slide-in-left'
                } ${
                  isLive
                    ? 'border-[var(--status-success-border)] border-l-[3px] border-l-[var(--status-success-text)]'
                    : isUrgent
                    ? 'border-[var(--status-danger-border)] border-l-[3px] border-l-[var(--status-danger-text)]'
                    : 'hover:border-[var(--accent-royal-border)]'
                }`}
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="badge-indigo text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full">
                      {activeItem.kategori}
                    </span>

                    <span
                      className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full whitespace-nowrap inline-flex items-center gap-1.5 tabular-nums ${badgeCls}`}
                    >
                      {isLive && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-success-text)]" />
                      )}
                      <span>{badge.label}</span>
                    </span>
                  </div>

                  <h4 className="font-extrabold text-sm text-[var(--text-primary)] leading-snug">
                    {activeItem.judul}
                  </h4>

                  {benefitChips.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {benefitChips.map((chip) => (
                        <span
                          key={chip}
                          className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--surface-1)] text-[var(--text-secondary)] border border-[var(--border-widget)]"
                        >
                          <Sparkles className="w-2.5 h-2.5 text-[var(--accent-cyan)] shrink-0" />
                          <span>{chip}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {remainingText && (
                    <p className="text-[11.5px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                      {remainingText}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)] pt-1">
                    {activeItem.pembicara_text && (
                      <div className="w-full flex items-start justify-between gap-1.5 min-w-0">
                        <span
                          title={activeItem.pembicara_text}
                          className="inline-flex items-start gap-1 min-w-0 flex-1"
                        >
                          <User className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 mt-0.5" />
                          <span
                            className={
                              isSpeakerExpanded ? 'leading-snug break-words' : 'truncate'
                            }
                          >
                            {activeItem.pembicara_text}
                          </span>
                        </span>

                        {isLongSpeaker && (
                          <button
                            type="button"
                            aria-expanded={isSpeakerExpanded}
                            onClick={() => handleToggleSpeaker(activeItem.id)}
                            className="inline-flex items-center gap-0.5 min-h-[32px] text-[10.5px] font-bold text-[var(--accent-royal)] hover:underline shrink-0 cursor-pointer px-2 py-1 rounded-md hover:bg-[var(--accent-royal-soft)] transition-colors duration-150"
                          >
                            <span>{isSpeakerExpanded ? 'Ringkas' : 'Detail'}</span>
                            {isSpeakerExpanded ? (
                              <ChevronUp className="w-3 h-3" />
                            ) : (
                              <ChevronDown className="w-3 h-3" />
                            )}
                          </button>
                        )}
                      </div>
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
                      <span>{activeItem.lokasi}</span>
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-widget)]">
                  <button
                    type="button"
                    onClick={() => handleShareOrCopyInfo(activeItem)}
                    aria-label="Bagikan atau salin info seminar"
                    className={`${
                      copiedId === activeItem.id ? 'btn-success' : 'btn-ghost'
                    } min-h-[40px] px-3.5 py-2 text-xs`}
                  >
                    {copiedId === activeItem.id ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Tersalin</span>
                      </>
                    ) : (
                      <>
                        <Share2 className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                        <span>Bagikan</span>
                      </>
                    )}
                  </button>

                  {activeItem.link_daftar && (
                    <a
                      href={activeItem.link_daftar}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="btn-primary tactile-btn min-h-[40px] px-4 py-2 text-xs whitespace-nowrap"
                    >
                      <span>Daftar</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </article>
            );
          })()}

          {hasStack && (
            <div
              className="flex items-center justify-center gap-1 pt-2"
              role="tablist"
              aria-label="Pilih agenda seminar"
            >
              {upcomingSeminars.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === safeSlideIndex}
                  aria-label={`Seminar ${idx + 1}: ${item.judul}`}
                  onClick={() => goSlide(idx)}
                  className="min-w-[28px] min-h-[36px] flex items-center justify-center cursor-pointer"
                >
                  <span
                    className={`h-1.5 rounded-full transition-all duration-150 ${
                      idx === safeSlideIndex
                        ? 'w-5 bg-[var(--accent-royal)]'
                        : 'w-1.5 bg-[var(--border-strong)] hover:bg-[var(--text-muted)]'
                    }`}
                  />
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}