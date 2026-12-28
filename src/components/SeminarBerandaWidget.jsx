import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  createActionRateLimiter,
  createDebouncedFn,
  getWibDateInfo,
  onPortalEvent,
  parsePembicaraList,
  readStorageJson,
  removeStorageKey,
  sanitizeHttpUrl,
  sanitizePlainText,
  shareContent,
  triggerHaptic,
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
const SEMINAR_EVENT_NAME = PORTAL_EVENTS.SEMINAR_UPDATED || 'sifp013-seminar-updated';
const SEMINAR_JSONLD_ID = 'portal-jsonld-seminar-events';
const SEMINAR_SELECT_COLUMNS =
  'id, judul, kategori, pembicara, lokasi, waktu_mulai, waktu_selesai, deskripsi, link_daftar, created_at';
const STRICT_MODE_JOIN_DELAY_MS = 60;
const BENEFIT_KEYWORD_RE =
  /(sertifikat|e-sertifikat|kak|poin|skpi|doorprize|gratis|free|snack|konsumsi|modul|materi|networking|relasi|merchandise|hadiah)/i;
const VIRTUAL_LOCATION_RE =
  /\b(online|zoom|gmeet|google meet|meet|webinar|youtube|discord|teams|streaming|daring)\b/i;
const PHYSICAL_LOCATION_RE =
  /\b(aula|auditorium|gedung|kampus|ruang|lab|viktor|pusat|balai|hotel|hall)\b/i;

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

function extractBenefitSummary(deskripsi) {
  const clean = sanitizePlainText(deskripsi || '', { maxLen: 260 });
  if (!clean) return { benefits: [], remainingText: '' };

  const segments = clean
    .split(/[•|,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length >= 2) {
    const benefits = [];
    const rest = [];
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (seg.length <= 28 && BENEFIT_KEYWORD_RE.test(seg) && benefits.length < 3) {
        benefits.push(seg);
      } else {
        rest.push(seg);
      }
    }
    if (benefits.length > 0) {
      return { benefits, remainingText: rest.join(' · ') };
    }
  }

  return { benefits: [], remainingText: clean };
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
    link_daftar: sanitizeHttpUrl(row.link_daftar || '', { httpsOnly: true }) || '',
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

function getSeminarBadge(mulaiIso, selesaiIso, nowTs) {
  const start = parseValidDate(mulaiIso);
  if (!start) return { label: 'Terjadwal', tone: 'far', formatted: '-' };

  const end = parseValidDate(selesaiIso);
  let formatted = '-';
  try {
    formatted = new Intl.DateTimeFormat('id-ID', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      timeZone: 'Asia/Jakarta',
    }).format(start);
  } catch {
    formatted = start.toLocaleDateString('id-ID', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
    });
  }

  const startMs = start.getTime();
  const endMs = end && end.getTime() > startMs ? end.getTime() : startMs + 2 * 3600000;

  if (nowTs >= startMs && nowTs <= endMs) {
    return { label: 'Berlangsung', tone: 'live', formatted };
  }

  if (nowTs > endMs) {
    return { label: 'Selesai', tone: 'past', formatted };
  }

  const todayKey = getWibDateInfo(nowTs).isoDate;
  const targetKey = getWibDateInfo(startMs).isoDate;

  if (todayKey && targetKey) {
    if (todayKey === targetKey) {
      return { label: 'Hari Ini', tone: 'urgent', formatted };
    }
    const todayMidnight = new Date(`${todayKey}T00:00:00+07:00`).getTime();
    const targetMidnight = new Date(`${targetKey}T00:00:00+07:00`).getTime();
    if (!Number.isNaN(todayMidnight) && !Number.isNaN(targetMidnight)) {
      const diffDays = Math.round((targetMidnight - todayMidnight) / 86400000);
      if (diffDays <= 0) {
        return { label: 'Hari Ini', tone: 'urgent', formatted };
      }
      if (diffDays === 1) {
        return { label: 'Besok', tone: 'urgent', formatted };
      }
      if (diffDays <= 7) {
        return { label: `H-${diffDays}`, tone: 'soon', formatted };
      }
      return { label: `H-${diffDays}`, tone: 'far', formatted };
    }
  }

  const fallbackDiffDays = Math.max(1, Math.ceil((startMs - nowTs) / 86400000));
  if (fallbackDiffDays === 1) {
    return { label: 'Besok', tone: 'urgent', formatted };
  }
  if (fallbackDiffDays <= 7) {
    return { label: `H-${fallbackDiffDays}`, tone: 'soon', formatted };
  }
  return { label: `H-${fallbackDiffDays}`, tone: 'far', formatted };
}

function syncSeminarEventsJsonLd(items) {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(SEMINAR_JSONLD_ID);

  const validItems = (Array.isArray(items) ? items : []).filter((item) =>
    Boolean(item?.judul && parseValidDate(item?.waktu_mulai))
  );

  if (validItems.length === 0) {
    if (existing) existing.remove();
    return;
  }

  const eventNodes = validItems.map((item) => {
    const startDate = parseValidDate(item.waktu_mulai);
    const endDate = parseValidDate(item.waktu_selesai);
    const lokasiText = sanitizePlainText(item.lokasi || 'Online / Aula', { maxLen: 120 });
    const hasVirtual = VIRTUAL_LOCATION_RE.test(lokasiText);
    const hasPhysical = PHYSICAL_LOCATION_RE.test(lokasiText);
    const isPureVirtual = hasVirtual && !hasPhysical;
    const isMixed = hasVirtual && hasPhysical;
    const safeUrl = sanitizeHttpUrl(item.link_daftar || '', { httpsOnly: true });

    const locationSchema = isMixed
      ? [
          { '@type': 'Place', name: lokasiText },
          {
            '@type': 'VirtualLocation',
            name: lokasiText,
            ...(safeUrl ? { url: safeUrl } : {}),
          },
        ]
      : isPureVirtual
      ? {
          '@type': 'VirtualLocation',
          name: lokasiText || 'Online',
          ...(safeUrl ? { url: safeUrl } : {}),
        }
      : {
          '@type': 'Place',
          name: lokasiText || 'Lokasi diumumkan',
        };

    const node = {
      '@type': 'Event',
      name: sanitizePlainText(item.judul, { maxLen: 180 }),
      startDate: startDate.toISOString(),
      endDate:
        endDate && endDate.getTime() > startDate.getTime()
          ? endDate.toISOString()
          : new Date(startDate.getTime() + 2 * 3600000).toISOString(),
      eventStatus: 'https://schema.org/EventScheduled',
      eventAttendanceMode: isMixed
        ? 'https://schema.org/MixedEventAttendanceMode'
        : isPureVirtual
        ? 'https://schema.org/OnlineEventAttendanceMode'
        : 'https://schema.org/OfflineEventAttendanceMode',
      location: locationSchema,
      inLanguage: 'id-ID',
    };

    if (item.deskripsi) {
      node.description = sanitizePlainText(item.deskripsi, { maxLen: 260 });
    }
    if (safeUrl) {
      node.url = safeUrl;
    }

    return node;
  });

  const payload = {
    '@context': 'https://schema.org',
    '@graph': eventNodes,
  };

  let scriptEl = existing;
  if (!scriptEl) {
    scriptEl = document.createElement('script');
    scriptEl.id = SEMINAR_JSONLD_ID;
    scriptEl.type = 'application/ld+json';
    document.head.appendChild(scriptEl);
  }
  scriptEl.textContent = JSON.stringify(payload);
}

export default function SeminarBerandaWidget({
  showAlert: propShowAlert = null,
  onOpenAll,
  onHasItemsChange = null,
}) {
  const portalCtx = usePortalData();
  const showAlert = propShowAlert || portalCtx?.showAlert || null;

  const [initialCache] = useState(() => readSeminarCache());
  const [seminars, setSeminars] = useState(() => initialCache);
  const [loading, setLoading] = useState(
    () => initialCache.length === 0 && isSupabaseConfigured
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

  // Velocity Tilt refs (Desktop Pointer-Only, 0 useState di pointermove)
  const tiltCardRef = useRef(null);
  const tiltRafRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (tiltRafRef.current !== null) window.cancelAnimationFrame(tiltRafRef.current);
    };
  }, []);

  const handleCardPointerMove = useCallback((e) => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (
      typeof window === 'undefined' ||
      !window.matchMedia?.('(hover: hover) and (pointer: fine)').matches ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const el = tiltCardRef.current;
    if (!el) return;

    const clientX = e.clientX;
    const clientY = e.clientY;

    if (tiltRafRef.current !== null) return;
    tiltRafRef.current = window.requestAnimationFrame(() => {
      tiltRafRef.current = null;
      const target = tiltCardRef.current;
      if (!target) return;
      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const nx = ((clientX - rect.left) / rect.width - 0.5) * 2;
      const ny = ((clientY - rect.top) / rect.height - 0.5) * 2;
      const rotY = Math.max(-4, Math.min(4, nx * 4));
      const rotX = Math.max(-4, Math.min(4, -ny * 4));

      target.setAttribute('data-tilting', 'true');
      target.style.setProperty('--vtilt-x', `${rotX.toFixed(2)}deg`);
      target.style.setProperty('--vtilt-y', `${rotY.toFixed(2)}deg`);
    });
  }, []);

  const handleCardPointerLeave = useCallback(() => {
    if (tiltRafRef.current !== null) {
      window.cancelAnimationFrame(tiltRafRef.current);
      tiltRafRef.current = null;
    }
    const el = tiltCardRef.current;
    if (!el) return;
    el.removeAttribute('data-tilting');
    el.style.setProperty('--vtilt-x', '0deg');
    el.style.setProperty('--vtilt-y', '0deg');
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

    const handlePullRefresh = () => {
      void fetchSeminars(true);
    };

    const handleStorageSync = (e) => {
      if (e.key === SEMINAR_CACHE_KEY && isMountedRef.current) {
        setSeminars(readSeminarCache());
      }
    };

    document.addEventListener('visibilitychange', handleResume, { passive: true });
    window.addEventListener('pageshow', handleResume, { passive: true });
    window.addEventListener('sifp013-pull-refresh', handlePullRefresh);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      unsubSeminarEvent();
      unsubKegiatanEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('sifp013-pull-refresh', handlePullRefresh);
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

  // Sinkronisasi JSON-LD Event publik (bersih tanpa PII & otomatis terhapus saat unmount)
  useEffect(() => {
    syncSeminarEventsJsonLd(upcomingSeminars);
    return () => {
      if (typeof document !== 'undefined') {
        const el = document.getElementById(SEMINAR_JSONLD_ID);
        if (el) el.remove();
      }
    };
  }, [upcomingSeminars]);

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
      triggerHaptic(8);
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
      triggerHaptic(10);
      const badge = getSeminarBadge(item.waktu_mulai, item.waktu_selesai, nowTimestamp);
      const jamRange = formatTimeRangeWib(item.waktu_mulai, item.waktu_selesai);
      const lines = [`INFO ${item.kategori.toUpperCase()}: ${item.judul}`];
      if (item.pembicara_text) lines.push(`Pembicara: ${item.pembicara_text}`);
      lines.push(`Tanggal: ${badge.formatted}${jamRange ? ` (${jamRange})` : ''}`);
      lines.push(`Lokasi: ${item.lokasi}`);
      if (item.link_daftar) lines.push(`Daftar: ${item.link_daftar}`);

      const shareText = lines.join('\n');
      const shareUrl =
        item.link_daftar || (typeof window !== 'undefined' ? window.location.origin : '');

      const res = await shareContent({
        title: `${item.kategori}: ${item.judul}`,
        text: shareText,
        url: shareUrl,
      });

      if (res.method === 'clipboard' && res.ok) {
        setCopiedId(item.id);
        showAlert?.('Info seminar tersalin.', 'sukses');
        if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          if (isMountedRef.current) setCopiedId('');
        }, 2000);
      } else if (res.method === 'failed') {
        showAlert?.('Gagal membagikan.', 'error');
      }
    },
    [nowTimestamp, showAlert]
  );

  if (!loading && upcomingSeminars.length === 0) {
    return null;
  }

  const activeItem = upcomingSeminars[safeSlideIndex] || null;

  return (
    <section
      className={`surface-widget rounded-2xl p-4 sm:p-5 space-y-3.5 animate-fade-in min-w-0 ${
        activeItem ? 'border-beam-card' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl badge-info flex items-center justify-center shrink-0">
            <Presentation className="w-4 h-4" />
          </div>
          <div className="flex items-center gap-1.5 min-w-0">
            <h3 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] truncate">
              Seminar
            </h3>
            {hasStack && (
              <span className="text-[11px] font-bold text-[var(--text-muted)] tabular-nums shrink-0">
                · {safeSlideIndex + 1}/{upcomingSeminars.length}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {hasStack && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => goSlide(safeSlideIndex - 1)}
                aria-label="Seminar sebelumnya"
                className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => goSlide(safeSlideIndex + 1)}
                aria-label="Seminar berikutnya"
                className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {typeof onOpenAll === 'function' && (
            <button
              type="button"
              onClick={onOpenAll}
              className="group inline-flex items-center gap-1 min-h-[38px] text-xs font-bold text-[var(--accent-royal)] hover:underline px-2 py-1.5 rounded-lg hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer"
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
            className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''}`}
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
        <div className="space-y-2.5" aria-hidden="true">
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
          className="relative skeleton-handoff min-w-0"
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
              ? 'badge-danger glow-badge-urgent-rose badge-urgent-pulse'
              : badge.tone === 'soon'
              ? 'badge-warning'
              : badge.tone === 'past'
              ? 'bg-[var(--bg-muted)] text-[var(--text-muted)] border border-[var(--border-widget)]'
              : 'badge-royal';

            const { benefits, remainingText } = extractBenefitSummary(activeItem.deskripsi);
            const isLongSpeaker = activeItem.pembicara_text.length > 42;
            const isSpeakerExpanded = Boolean(expandedSpeakers[activeItem.id]);

            return (
              <article
                ref={tiltCardRef}
                key={activeItem.id}
                onPointerMove={handleCardPointerMove}
                onPointerLeave={handleCardPointerLeave}
                className={`velocity-tilt-card relative z-10 surface-sub p-3.5 sm:p-4 rounded-xl overflow-hidden flex flex-col gap-2.5 min-w-0 transition-colors duration-150 ${
                  slideDir === 'right' ? 'animate-slide-in-right' : 'animate-slide-in-left'
                } ${
                  isLive
                    ? 'glow-status-live border-[var(--status-success-border)]'
                    : isUrgent
                    ? 'border-[var(--status-danger-border)] border-l-[3px] border-l-[var(--status-danger-text)]'
                    : 'hover:border-[var(--accent-royal-border)]'
                }`}
              >
                <div className="space-y-1.5 min-w-0">
                  {/* Maks. 2 pill utama: Kategori + Status Waktu */}
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span className="badge-indigo text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full truncate max-w-[60%]">
                      {activeItem.kategori}
                    </span>

                    <span
                      className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full whitespace-nowrap inline-flex items-center gap-1.5 tabular-nums shrink-0 ${badgeCls}`}
                    >
                      {isLive && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-success-text)] glow-dot-emerald" />
                      )}
                      <span>{badge.label}</span>
                    </span>
                  </div>

                  <h4 className="font-extrabold text-sm text-[var(--text-primary)] leading-snug break-words">
                    {activeItem.judul}
                  </h4>

                  {benefits.length > 0 && (
                    <p className="text-[11px] font-semibold text-[var(--accent-cyan)] inline-flex items-start gap-1 flex-wrap min-w-0 break-words">
                      <Sparkles className="w-3 h-3 shrink-0 mt-0.5" />
                      <span className="min-w-0 break-words">{benefits.join(' · ')}</span>
                    </p>
                  )}

                  {remainingText && (
                    <p className="text-[11.5px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed break-words">
                      {remainingText}
                    </p>
                  )}

                  {/* Metadata sekunder polos bertitik (·) + tabular-nums + aman di 360px */}
                  <div className="space-y-1 text-xs text-[var(--text-secondary)] pt-0.5 min-w-0">
                    {activeItem.pembicara_text && (
                      <div className="w-full flex items-start justify-between gap-1.5 min-w-0">
                        <span
                          title={activeItem.pembicara_text}
                          className="inline-flex items-start gap-1 min-w-0 flex-1"
                        >
                          <User className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 mt-0.5" />
                          <span
                            className={
                              isSpeakerExpanded
                                ? 'leading-snug break-words min-w-0'
                                : 'truncate min-w-0'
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

                    <div className="text-[11.5px] text-[var(--text-muted)] flex flex-wrap items-center gap-x-1.5 gap-y-1 tabular-nums min-w-0">
                      <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)] shrink-0">
                        <Calendar className="w-3 h-3 text-[var(--accent-cyan)] shrink-0" />
                        <span>{badge.formatted}</span>
                      </span>
                      {jamRange && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="shrink-0">{jamRange}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span
                        title={activeItem.lokasi}
                        className="inline-flex items-center gap-1 min-w-0 max-w-full"
                      >
                        <MapPin className="w-3 h-3 shrink-0" />
                        <span className="truncate min-w-0">{activeItem.lokasi}</span>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-widget)]">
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
                        <Check className="w-3.5 h-3.5 btn-morph-check" />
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
                      rel="noopener noreferrer"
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