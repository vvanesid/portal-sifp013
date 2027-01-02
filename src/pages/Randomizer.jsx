import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  MAX_RANDOMIZER_HISTORY,
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  buildRandomizerPayload,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  mapSupabaseError,
  maskNim,
  mergeRandomizerHistoryList,
  normalizeRandomizerRecord,
  onPortalEvent,
  readSecureStorageJson,
  removeRandomizerHistoryItem,
  sanitizePlainText,
  triggerHaptic,
  verifyAuthorizedAdmin,
  withTransientRetry,
  writeSecureStorageJson,
} from '../utils/portalUtils';
import {
  Check,
  CheckSquare,
  ChevronRight,
  Copy,
  Download,
  Edit3,
  History,
  Image as ImageIcon,
  Loader2,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Shuffle,
  Sparkles,
  Square,
  Trash2,
  UserCheck,
  Users,
  WifiOff,
  X,
} from 'lucide-react';

const ROSTER_CACHE_KEY = 'sifp013_randomizer_roster_v3';
const HISTORY_CACHE_KEY = 'sifp013_randomizer_history_v3';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const LOCAL_MUTATION_ECHO_MS = 4500;
const HIGHLIGHT_DURATION_MS = 12000;
const HEAD_CHECK_INTERVAL_MS = 8000;
const STRICT_MODE_JOIN_DELAY_MS = 60;
const RANDOMIZER_EVENT_NAME =
  PORTAL_EVENTS.RANDOMIZER_UPDATED || 'sifp013-randomizer-updated';

const MAHASISWA_ROSTER_COLUMNS = 'id, no, nim, nama';
const HISTORY_SELECT_COLUMNS = 'id, judul, groups, created_at';
const HISTORY_HEAD_COLUMNS = 'id, judul';

function sanitizeText(val, maxLen = 200) {
  return sanitizePlainText(val, { maxLen });
}

function buildHeadSignature(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  return rows
    .slice(0, 5)
    .map(
      (r) =>
        `${String(r?.id ?? '').trim()}|${sanitizeText(r?.judul || 'Pembagian Kelompok', 120)}`
    )
    .join(';;');
}

function isInternalStudent(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  const nim = String(row.nim ?? '').trim().toUpperCase();
  if (nim.startsWith('EXT-')) return false;
  return Boolean(String(row.nama || '').trim());
}

// Minimalisasi data UU PDP: hanya ambil id, no, nama, dan nim
function normalizeStudentRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const nim = sanitizeText(row.nim ?? '', 40);
  const nama = sanitizeText(row.nama || '', 140);
  if (!nama) return null;

  const rawId = row.id ?? (nim || nama);
  if (rawId === null || rawId === undefined || String(rawId).trim() === '') return null;

  const parsedNo = Number(row.no);

  return {
    id: String(rawId).trim(),
    no: Number.isFinite(parsedNo) && parsedNo > 0 ? parsedNo : null,
    nama,
    nim,
  };
}

function readRosterCache() {
  const raw = readSecureStorageJson(ROSTER_CACHE_KEY, null);
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map(normalizeStudentRow).filter(Boolean);
  }
  if (typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.items)) {
    if (raw.cachedAt && Date.now() - Number(raw.cachedAt) > CACHE_TTL_MS) return [];
    return raw.items.map(normalizeStudentRow).filter(Boolean);
  }
  return [];
}

function writeRosterCache(list) {
  const clean = (Array.isArray(list) ? list : [])
    .map(normalizeStudentRow)
    .filter(Boolean);
  writeSecureStorageJson(ROSTER_CACHE_KEY, {
    items: clean,
    cachedAt: Date.now(),
  });
}

function readLocalHistoryCache() {
  const raw = readSecureStorageJson(HISTORY_CACHE_KEY, null);
  if (!raw) return [];
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.items)
    ? raw.cachedAt && Date.now() - Number(raw.cachedAt) > CACHE_TTL_MS
      ? []
      : raw.items
    : [];

  let merged = [];
  for (let i = 0; i < items.length; i += 1) {
    const clean = normalizeRandomizerRecord(items[i]);
    if (clean) merged = mergeRandomizerHistoryList(merged, clean, MAX_RANDOMIZER_HISTORY);
  }
  return merged;
}

function writeLocalHistoryCache(list) {
  const clean = (Array.isArray(list) ? list : [])
    .map(normalizeRandomizerRecord)
    .filter(Boolean)
    .slice(0, MAX_RANDOMIZER_HISTORY);
  writeSecureStorageJson(HISTORY_CACHE_KEY, {
    items: clean,
    cachedAt: Date.now(),
  });
}

// CSPRNG unbiased integer dalam rentang [0, maxExclusive)
function secureRandomInt(maxExclusive) {
  if (maxExclusive <= 1) return 0;
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    const maxUint32 = 0xffffffff;
    const limit = maxUint32 - (maxUint32 % maxExclusive);
    const buf = new Uint32Array(1);
    let rand = 0;
    do {
      window.crypto.getRandomValues(buf);
      rand = buf[0];
    } while (rand >= limit);
    return rand % maxExclusive;
  }
  throw new Error('UNSUPPORTED_CRYPTO');
}

function cryptoShuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = secureRandomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Fallback deterministik FNV-1a 64-bit bila subtle crypto tidak aktif
function fnv1aDigestHex(input) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const partA = (h1 >>> 0).toString(16).padStart(8, '0');
  const partB = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${partA}${partB}`.slice(0, 12).toUpperCase();
}

async function computeAuditDigest(payloadText) {
  try {
    if (typeof window !== 'undefined' && window.crypto?.subtle) {
      const encoded = new TextEncoder().encode(payloadText);
      const hashBuffer = await window.crypto.subtle.digest('SHA-256', encoded);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 12)
        .toUpperCase();
    }
  } catch {
    // Lanjut ke fallback deterministik FNV-1a
  }
  return fnv1aDigestHex(payloadText);
}

// Proteksi OWASP CSV Formula Injection
function escapeCsvCell(value) {
  let str = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  if (/^\s*[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (str.includes('"') || str.includes(',') || str.includes(';')) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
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

function formatWibTimestamp(isoString) {
  if (!isoString) return '-';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '-';
  return (
    new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Jakarta',
    }).format(d) + ' WIB'
  );
}

function buildAuditInfoFromRecord(record) {
  return {
    id: record.id,
    hash: record.audit_hash || 'ARSIP',
    timestamp: record.created_at,
    totalPeserta: record.total_peserta,
    jumlahKelompok: record.jumlah_kelompok,
    judul: record.judul || 'Arsip Kelompok',
    isSavedArchive: true,
  };
}

export default function Randomizer({
  isAdmin = false,
  showAlert: propShowAlert = null,
  showConfirm = null,
}) {
  const sessionTitleId = useId();
  const targetInputId = useId();

  const portalCtx = usePortalData();
  const ctxShowAlert = portalCtx?.showAlert;
  const ctxIsAuthenticated = portalCtx?.isAuthenticated;
  const ctxRandomizerHistory = portalCtx?.randomizerHistory;
  const ctxRandomizerStatus = portalCtx?.randomizerRealtimeStatus;
  const ctxRefreshRandomizerData = portalCtx?.refreshRandomizerData;
  const ctxSyncLocalRandomizerMutation = portalCtx?.syncLocalRandomizerMutation;
  const hasPortalHistorySync = Array.isArray(ctxRandomizerHistory);
  const studyGroupsEnabled = Boolean(
    typeof portalCtx?.isFiturAktif === 'function'
      ? portalCtx.isFiturAktif('study_groups')
      : false
  );

  const showAlert = propShowAlert || ctxShowAlert || null;
  const isGuestView = ctxIsAuthenticated === false && !isAdmin;
  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [students, setStudents] = useState(() => readRosterCache());
  const [loadingRoster, setLoadingRoster] = useState(
    () => readRosterCache().length === 0 && isSupabaseConfigured
  );
  const [refreshing, setRefreshing] = useState(false);

  // Pengaturan Pembagian
  const [splitMode, setSplitMode] = useState('byGroupCount');
  const [groupCount, setGroupCount] = useState(6);
  const [groupSize, setGroupSize] = useState(5);
  const [sessionTitle, setSessionTitle] = useState('');
  const [autoLeader, setAutoLeader] = useState(true);

  // Seleksi Peserta
  const [excludedIds, setExcludedIds] = useState(() => new Set());
  const [participantDrawerOpen, setParticipantDrawerOpen] = useState(true);
  const [participantSearch, setParticipantSearch] = useState('');
  const deferredParticipantSearch = useDeferredValue(participantSearch);

  // Arsip Lokal Fallback (dipakai hanya bila PortalContext belum menyediakan state global)
  const [standaloneHistory, setStandaloneHistory] = useState(() => readLocalHistoryCache());
  const [standaloneRealtimeStatus, setStandaloneRealtimeStatus] = useState(() =>
    isSupabaseConfigured ? 'connecting' : 'offline'
  );
  const [loadingHistory, setLoadingHistory] = useState(
    () =>
      !hasPortalHistorySync && readLocalHistoryCache().length === 0 && isSupabaseConfigured
  );

  // Sumber Tunggal Daftar Arsip (terdeduplikasi)
  const historyList = useMemo(() => {
    const source = hasPortalHistorySync ? ctxRandomizerHistory : standaloneHistory;
    if (!Array.isArray(source)) return [];
    let cleanList = [];
    for (let i = 0; i < source.length; i += 1) {
      const normalized = normalizeRandomizerRecord(source[i]);
      if (normalized) {
        cleanList = mergeRandomizerHistoryList(cleanList, normalized, MAX_RANDOMIZER_HISTORY);
      }
    }
    return cleanList;
  }, [hasPortalHistorySync, ctxRandomizerHistory, standaloneHistory]);

  const realtimeStatus = !isOnline
    ? 'offline'
    : hasPortalHistorySync
    ? ctxRandomizerStatus || (isSupabaseConfigured ? 'connecting' : 'offline')
    : standaloneRealtimeStatus;

  const [initialLatestArchive] = useState(() => {
    const seedList = hasPortalHistorySync ? ctxRandomizerHistory : readLocalHistoryCache();
    return Array.isArray(seedList) && seedList.length > 0
      ? normalizeRandomizerRecord(seedList[0])
      : null;
  });

  const [groups, setGroups] = useState(() => initialLatestArchive?.groups || []);
  const [auditInfo, setAuditInfo] = useState(() =>
    initialLatestArchive ? buildAuditInfoFromRecord(initialLatestArchive) : null
  );
  const [activeHistoryId, setActiveHistoryId] = useState(() => initialLatestArchive?.id || '');
  const [stashedPreview, setStashedPreview] = useState(null);
  const [liveBanner, setLiveBanner] = useState(null);
  const [highlightedId, setHighlightedId] = useState('');
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedGroupKey, setCopiedGroupKey] = useState('');

  // Pencarian, Edit Judul & Aksi Arsip
  const [historySearch, setHistorySearch] = useState('');
  const deferredHistorySearch = useDeferredValue(historySearch);
  const [savingHistory, setSavingHistory] = useState(false);
  const [editingHistoryId, setEditingHistoryId] = useState('');
  const [editHistoryTitle, setEditHistoryTitle] = useState('');
  const [savingEditId, setSavingEditId] = useState('');
  const [deletingHistoryId, setDeletingHistoryId] = useState('');

  const isMountedRef = useRef(true);
  const copyTimerRef = useRef(null);
  const groupCopyTimerRef = useRef(null);
  const highlightTimerRef = useRef(null);
  const rosterSeqRef = useRef(0);
  const historySeqRef = useRef(0);
  const savingRef = useRef(false);
  const editingRef = useRef(false);
  const deletingRef = useRef(false);
  const headCheckInflightRef = useRef(false);
  const realtimeStatusRef = useRef(realtimeStatus);
  const recentLocalMutationsRef = useRef(new Map());
  const actionRateLimiterRef = useRef(createActionRateLimiter(1200));

  const activeStateRef = useRef({
    groups: initialLatestArchive?.groups || [],
    auditInfo: initialLatestArchive ? buildAuditInfoFromRecord(initialLatestArchive) : null,
    activeHistoryId: initialLatestArchive?.id || '',
    historyList,
  });

  useEffect(() => {
    activeStateRef.current = {
      groups,
      auditInfo,
      activeHistoryId,
      historyList,
    };
  }, [groups, auditInfo, activeHistoryId, historyList]);

  useEffect(() => {
    realtimeStatusRef.current = realtimeStatus;
  }, [realtimeStatus]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (groupCopyTimerRef.current) window.clearTimeout(groupCopyTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Pantau status online/offline agar mutasi jaringan aman
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const markLocalMutationId = useCallback((id) => {
    if (!id) return;
    const now = Date.now();
    recentLocalMutationsRef.current.set(String(id), now);
    recentLocalMutationsRef.current.forEach((ts, key) => {
      if (now - ts > LOCAL_MUTATION_ECHO_MS * 2) {
        recentLocalMutationsRef.current.delete(key);
      }
    });
  }, []);

  const isRecentLocalMutation = useCallback((id) => {
    if (!id) return false;
    const ts = recentLocalMutationsRef.current.get(String(id));
    return Boolean(ts && Date.now() - ts < LOCAL_MUTATION_ECHO_MS);
  }, []);

  const triggerLiveHighlight = useCallback((id, label, action) => {
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    setHighlightedId(id || '');
    setLiveBanner({ id: id || '', label, action });
    highlightTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) {
        setHighlightedId('');
        setLiveBanner(null);
      }
    }, HIGHLIGHT_DURATION_MS);
  }, []);

  const applyArchiveToActiveView = useCallback((record, { preserveLocalDraft = false } = {}) => {
    if (!record || !Array.isArray(record.groups) || record.groups.length === 0) return;

    const current = activeStateRef.current;
    if (
      preserveLocalDraft &&
      current.groups.length > 0 &&
      current.auditInfo &&
      !current.auditInfo.isSavedArchive
    ) {
      setStashedPreview({
        groups: current.groups,
        auditInfo: current.auditInfo,
      });
    } else if (!preserveLocalDraft) {
      setStashedPreview(null);
    }

    setGroups(record.groups);
    setAuditInfo(buildAuditInfoFromRecord(record));
    setActiveHistoryId(record.id);
  }, []);

  const formatVisibleNim = useCallback(
    (nim) => {
      const clean = sanitizeText(nim ?? '', 40);
      if (!clean) return '';
      return isGuestView ? maskNim(clean) : clean;
    },
    [isGuestView]
  );

  const fetchStudents = useCallback(
    async ({ notify = false } = {}) => {
      if (!isSupabaseConfigured) return;

      const seq = ++rosterSeqRef.current;

      try {
        const { data, error } = await withTransientRetry(() =>
          supabase
            .from('mahasiswa')
            .select(MAHASISWA_ROSTER_COLUMNS)
            .order('nama', { ascending: true })
        );

        if (!isMountedRef.current || seq !== rosterSeqRef.current) return;

        if (error) {
          if (notify) {
            showAlert?.(mapSupabaseError(error, 'Gagal memuat data mahasiswa.'), 'error');
          }
        } else if (Array.isArray(data)) {
          const internalOnly = data
            .filter(isInternalStudent)
            .map(normalizeStudentRow)
            .filter(Boolean)
            .sort((a, b) => a.nama.localeCompare(b.nama, 'id'));

          const validIds = new Set(internalOnly.map((s) => s.id));
          setStudents(internalOnly);
          setExcludedIds((prev) => {
            const next = new Set();
            prev.forEach((id) => {
              if (validIds.has(id)) next.add(id);
            });
            return next;
          });
          writeRosterCache(internalOnly);
          if (notify) {
            showAlert?.(`${internalOnly.length} peserta diperbarui.`, 'sukses');
          }
        }
      } catch (err) {
        if (isMountedRef.current && seq === rosterSeqRef.current && notify) {
          showAlert?.(mapSupabaseError(err, 'Gagal memuat data mahasiswa.'), 'error');
        }
      } finally {
        if (isMountedRef.current && seq === rosterSeqRef.current) {
          setLoadingRoster(false);
        }
      }
    },
    [showAlert]
  );

  const fetchHistory = useCallback(
    async ({ emitDiff = false, promoteNewer = false } = {}) => {
      if (!isSupabaseConfigured) return [];

      const promoteIfNeeded = (latestList) => {
        if (!Array.isArray(latestList) || latestList.length === 0) return;
        const newest = latestList[0];
        if (!newest || !Array.isArray(newest.groups) || newest.groups.length === 0) return;

        const current = activeStateRef.current;
        if (current.groups.length === 0) {
          applyArchiveToActiveView(newest);
          return;
        }

        if (
          promoteNewer &&
          current.auditInfo?.isSavedArchive &&
          newest.id !== current.activeHistoryId
        ) {
          const currentTs = current.auditInfo?.timestamp
            ? new Date(current.auditInfo.timestamp).getTime()
            : 0;
          const newestTs = newest.created_at ? new Date(newest.created_at).getTime() : 0;
          if (newestTs > currentTs) {
            applyArchiveToActiveView(newest);
          }
        }
      };

      if (typeof ctxRefreshRandomizerData === 'function') {
        const synced = await ctxRefreshRandomizerData({ emitDiff });
        if (isMountedRef.current && Array.isArray(synced)) {
          writeLocalHistoryCache(synced);
          promoteIfNeeded(synced);
        }
        return Array.isArray(synced) ? synced : [];
      }

      const seq = ++historySeqRef.current;

      try {
        const { data, error } = await withTransientRetry(() =>
          supabase
            .from('riwayat_randomizer')
            .select(HISTORY_SELECT_COLUMNS)
            .order('created_at', { ascending: false })
            .limit(MAX_RANDOMIZER_HISTORY)
        );

        if (!isMountedRef.current || seq !== historySeqRef.current) return [];

        if (!error && Array.isArray(data)) {
          let normalized = [];
          for (let i = 0; i < data.length; i += 1) {
            const clean = normalizeRandomizerRecord(data[i]);
            if (clean) {
              normalized = mergeRandomizerHistoryList(normalized, clean, MAX_RANDOMIZER_HISTORY);
            }
          }
          setStandaloneHistory(normalized);
          writeLocalHistoryCache(normalized);
          promoteIfNeeded(normalized);
          return normalized;
        }
      } catch {
        // Pertahankan arsip dari cache lokal saat offline
      } finally {
        if (isMountedRef.current && seq === historySeqRef.current) {
          setLoadingHistory(false);
        }
      }
      return [];
    },
    [ctxRefreshRandomizerData, applyArchiveToActiveView]
  );

  const handleManualRefresh = useCallback(async () => {
    if (!isSupabaseConfigured || !isOnline) return;
    if (!actionRateLimiterRef.current.tryAcquire()) return;

    triggerHaptic(8);
    setRefreshing(true);
    try {
      await Promise.all([
        fetchStudents({ notify: true }),
        fetchHistory({ emitDiff: true, promoteNewer: true }),
      ]);
    } finally {
      if (isMountedRef.current) setRefreshing(false);
    }
  }, [isOnline, fetchStudents, fetchHistory]);

  const handleIncomingRandomizerEvent = useCallback(
    (detail) => {
      if (!isMountedRef.current || !detail || typeof detail !== 'object') return;

      const eventType = String(detail.type || '').toUpperCase();
      const source = String(detail.source || 'realtime');
      const incomingRecord = detail.record ? normalizeRandomizerRecord(detail.record) : null;
      const targetId = String(detail.id || incomingRecord?.id || '');

      if (!hasPortalHistorySync) {
        if ((eventType === 'INSERT' || eventType === 'UPDATE') && incomingRecord) {
          setStandaloneHistory((prev) => {
            const next = mergeRandomizerHistoryList(prev, incomingRecord, MAX_RANDOMIZER_HISTORY);
            writeLocalHistoryCache(next);
            return next;
          });
        } else if (eventType === 'DELETE' && targetId) {
          setStandaloneHistory((prev) => {
            const next = removeRandomizerHistoryItem(prev, targetId);
            writeLocalHistoryCache(next);
            return next;
          });
        }
      }

      if (source === 'local' || isRecentLocalMutation(targetId)) {
        return;
      }

      if (eventType === 'INSERT' && incomingRecord && incomingRecord.groups.length > 0) {
        applyArchiveToActiveView(incomingRecord, { preserveLocalDraft: true });
        triggerLiveHighlight(incomingRecord.id, 'Baru', 'INSERT');
        showAlert?.(`Hasil baru: ${incomingRecord.judul}`, 'info');
      } else if (eventType === 'UPDATE' && incomingRecord) {
        if (activeStateRef.current.activeHistoryId === incomingRecord.id) {
          applyArchiveToActiveView(incomingRecord);
        }
        triggerLiveHighlight(incomingRecord.id, 'Diperbarui', 'UPDATE');
        showAlert?.(`Arsip diperbarui: ${incomingRecord.judul}`, 'info');
      } else if (eventType === 'DELETE' && targetId) {
        if (activeStateRef.current.activeHistoryId === targetId) {
          const remaining = removeRandomizerHistoryItem(
            activeStateRef.current.historyList,
            targetId
          );
          if (remaining.length > 0) {
            applyArchiveToActiveView(remaining[0]);
          } else {
            setGroups([]);
            setAuditInfo(null);
            setActiveHistoryId('');
          }
          setLiveBanner(null);
          showAlert?.('Arsip yang dibuka dihapus admin.', 'warning');
        }
      }
    },
    [
      hasPortalHistorySync,
      isRecentLocalMutation,
      applyArchiveToActiveView,
      triggerLiveHighlight,
      showAlert,
    ]
  );

  useEffect(() => {
    fetchStudents();
    fetchHistory({ emitDiff: false, promoteNewer: true });

    const debouncedStudents = createDebouncedFn(() => fetchStudents(), 350);
    const debouncedHistory = createDebouncedFn(() => fetchHistory({ emitDiff: true }), 350);

    let cancelled = false;
    let channel = null;
    const joinTimer = isSupabaseConfigured
      ? window.setTimeout(() => {
          if (cancelled || !isMountedRef.current) return;
          const channelName = `randomizer-roster-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2, 6)}`;
          channel = supabase
            .channel(channelName)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'mahasiswa' },
              debouncedStudents
            );

          if (!hasPortalHistorySync) {
            channel.on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'riwayat_randomizer' },
              (payload) => {
                const eventType = String(payload?.eventType || '').toUpperCase();
                if (eventType === 'DELETE') {
                  const deletedId = String(payload?.old?.id || '');
                  if (deletedId) {
                    handleIncomingRandomizerEvent({
                      type: 'DELETE',
                      id: deletedId,
                      record: null,
                      source: 'realtime',
                    });
                  } else {
                    debouncedHistory();
                  }
                  return;
                }
                const clean = normalizeRandomizerRecord(payload?.new);
                if (clean && clean.groups.length > 0) {
                  handleIncomingRandomizerEvent({
                    type: eventType === 'UPDATE' ? 'UPDATE' : 'INSERT',
                    id: clean.id,
                    record: clean,
                    source: 'realtime',
                  });
                } else {
                  debouncedHistory();
                }
              }
            );
          }

          channel.subscribe((status) => {
            if (hasPortalHistorySync || !isMountedRef.current || cancelled) return;
            if (status === 'SUBSCRIBED') setStandaloneRealtimeStatus('live');
            else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
              setStandaloneRealtimeStatus('reconnecting');
            } else if (status === 'CLOSED') {
              setStandaloneRealtimeStatus('offline');
            }
          });
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    const unsubAnggota = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, debouncedStudents);
    const unsubRandomizer = onPortalEvent(RANDOMIZER_EVENT_NAME, handleIncomingRandomizerEvent);

    const handleStorageSync = (e) => {
      if (!isMountedRef.current) return;
      if (e.key === ROSTER_CACHE_KEY) {
        setStudents(readRosterCache());
      } else if (e.key === HISTORY_CACHE_KEY && !hasPortalHistorySync) {
        const synced = readLocalHistoryCache();
        setStandaloneHistory(synced);
        if (synced[0] && synced[0].id !== activeStateRef.current.activeHistoryId) {
          handleIncomingRandomizerEvent({
            type: 'INSERT',
            id: synced[0].id,
            record: synced[0],
            source: 'storage',
          });
        }
      }
    };

    const handlePullRefresh = () => {
      void handleManualRefresh();
    };

    window.addEventListener('storage', handleStorageSync);
    window.addEventListener('sifp013-pull-refresh', handlePullRefresh);

    return () => {
      cancelled = true;
      if (joinTimer) window.clearTimeout(joinTimer);
      debouncedStudents.cancel();
      debouncedHistory.cancel();
      unsubAnggota();
      unsubRandomizer();
      window.removeEventListener('storage', handleStorageSync);
      window.removeEventListener('sifp013-pull-refresh', handlePullRefresh);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [
    hasPortalHistorySync,
    fetchStudents,
    fetchHistory,
    handleIncomingRandomizerEvent,
    handleManualRefresh,
  ]);

  // Fallback heartbeat tiap 8 detik: hanya berjalan saat WebSocket belum/tidak berstatus 'live'
  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;

    const checkArchiveHead = async () => {
      if (
        !isMountedRef.current ||
        document.hidden ||
        realtimeStatusRef.current === 'live' ||
        headCheckInflightRef.current
      ) {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      headCheckInflightRef.current = true;
      try {
        const { data, error } = await supabase
          .from('riwayat_randomizer')
          .select(HISTORY_HEAD_COLUMNS)
          .order('created_at', { ascending: false })
          .limit(5);

        if (!isMountedRef.current || error || !Array.isArray(data)) return;

        const remoteSig = buildHeadSignature(data);
        const localSig = buildHeadSignature(activeStateRef.current.historyList);

        if (remoteSig !== localSig) {
          await fetchHistory({ emitDiff: true, promoteNewer: true });
        }
      } catch {
        // Abaikan jika gangguan koneksi sementara
      } finally {
        headCheckInflightRef.current = false;
      }
    };

    const timerId = window.setInterval(checkArchiveHead, HEAD_CHECK_INTERVAL_MS);
    return () => window.clearInterval(timerId);
  }, [fetchHistory]);

  const activeParticipants = useMemo(
    () => students.filter((s) => !excludedIds.has(s.id)),
    [students, excludedIds]
  );

  // Estimasi distribusi anggota per kelompok sebelum tombol "Acak Sekarang" ditekan
  const distributionSummary = useMemo(() => {
    const total = activeParticipants.length;
    if (total < 2) return null;

    let numGroups = 2;
    if (splitMode === 'byGroupCount') {
      numGroups = Math.max(2, Math.min(total, Math.floor(Number(groupCount) || 2)));
    } else {
      const safeSize = Math.max(
        1,
        Math.min(Math.max(1, total - 1), Math.floor(Number(groupSize) || 2))
      );
      numGroups = Math.max(2, Math.min(total, Math.ceil(total / safeSize)));
    }

    const minSize = Math.floor(total / numGroups);
    const maxSize = Math.ceil(total / numGroups);
    return {
      numGroups,
      minSize,
      maxSize,
      label:
        minSize === maxSize
          ? `Estimasi: ${numGroups} kelompok · ${minSize} org/kelompok`
          : `Estimasi: ${numGroups} kelompok · ${minSize}–${maxSize} org/kelompok`,
    };
  }, [activeParticipants.length, splitMode, groupCount, groupSize]);

  const filteredDrawerStudents = useMemo(() => {
    const q = deferredParticipantSearch.trim().toLowerCase();
    if (!q) return students;
    return students.filter(
      (s) => s.nama.toLowerCase().includes(q) || s.nim.toLowerCase().includes(q)
    );
  }, [students, deferredParticipantSearch]);

  const filteredHistoryList = useMemo(() => {
    const q = deferredHistorySearch.trim().toLowerCase();
    if (!q) return historyList;
    return historyList.filter((item) => {
      if (item.judul.toLowerCase().includes(q)) return true;
      if (item.audit_hash && item.audit_hash.toLowerCase().includes(q)) return true;
      return item.groups.some((g) =>
        g.anggota.some((m) => m.nama.toLowerCase().includes(q))
      );
    });
  }, [historyList, deferredHistorySearch]);

  const toggleExcludeStudent = useCallback((id) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleGenerateGroups = useCallback(async () => {
    const pool = activeParticipants;
    if (pool.length < 2) {
      showAlert?.('Pilih minimal 2 peserta.', 'error');
      return;
    }

    triggerHaptic(10);
    let targetGroups = 2;
    if (splitMode === 'byGroupCount') {
      const parsed = Math.floor(Number(groupCount) || 2);
      targetGroups = Math.max(2, Math.min(pool.length, parsed));
    } else {
      const parsedSize = Math.floor(Number(groupSize) || 2);
      const safeSize = Math.max(1, Math.min(Math.max(1, pool.length - 1), parsedSize));
      targetGroups = Math.max(2, Math.min(pool.length, Math.ceil(pool.length / safeSize)));
    }

    let shuffled = [];
    try {
      shuffled = cryptoShuffle(pool);
    } catch {
      showAlert?.('Browser tidak mendukung acak aman.', 'error');
      return;
    }

    const buckets = Array.from({ length: targetGroups }, (_, idx) => ({
      nomor: idx + 1,
      namaKelompok: `Kelompok ${idx + 1}`,
      anggota: [],
    }));

    shuffled.forEach((student, index) => {
      const bucketIdx = index % targetGroups;
      buckets[bucketIdx].anggota.push({
        id: student.id,
        nama: student.nama,
        nim: student.nim,
        isLeader: autoLeader && buckets[bucketIdx].anggota.length === 0,
      });
    });

    const timestampIso = new Date().toISOString();
    const rawFingerprint = `${timestampIso}|${pool.length}|${targetGroups}|${buckets
      .map((b) => b.anggota.map((a) => a.nim || a.nama).join(','))
      .join(';')}`;
    const digest = await computeAuditDigest(rawFingerprint);

    if (!isMountedRef.current) return;

    setGroups(buckets);
    setActiveHistoryId('');
    setStashedPreview(null);
    setLiveBanner(null);
    setAuditInfo({
      hash: digest,
      timestamp: timestampIso,
      totalPeserta: pool.length,
      jumlahKelompok: targetGroups,
      judul: sanitizeText(sessionTitle, 100) || `Pembagian (${targetGroups} Kelompok)`,
      isSavedArchive: false,
    });
  }, [activeParticipants, splitMode, groupCount, groupSize, autoLeader, sessionTitle, showAlert]);

  const handleRestoreStashedPreview = useCallback(() => {
    if (!stashedPreview) return;
    setGroups(stashedPreview.groups);
    setAuditInfo(stashedPreview.auditInfo);
    setActiveHistoryId('');
    setStashedPreview(null);
    setLiveBanner(null);
  }, [stashedPreview]);

  const formatPlainTextResult = useCallback(() => {
    if (groups.length === 0) return '';
    const title = auditInfo?.judul || `Hasil Pembagian Kelompok ${kodeKelas}`;
    const header = [
      `*${title}*`,
      `${kodeKelas} · ${auditInfo?.totalPeserta || 0} mahasiswa`,
      auditInfo?.hash ? `Kode Audit: #${auditInfo.hash}` : '',
      '',
    ]
      .filter(Boolean)
      .join('\n');

    const body = groups
      .map((g) => {
        const lines = g.anggota.map((m, i) => {
          const leaderTag = m.isLeader ? ' (Ketua)' : '';
          const visibleNim = formatVisibleNim(m.nim);
          const nimTag = visibleNim ? ` — ${visibleNim}` : '';
          return `${i + 1}. ${m.nama}${nimTag}${leaderTag}`;
        });
        return `*${g.namaKelompok || `Kelompok ${g.nomor}`}* (${g.anggota.length} org)\n${lines.join('\n')}`;
      })
      .join('\n\n');

    return `${header}\n${body}`;
  }, [groups, auditInfo, kodeKelas, formatVisibleNim]);

  const handleCopyAll = useCallback(async () => {
    const text = formatPlainTextResult();
    if (!text) return;
    triggerHaptic(10);
    const ok = await copyToClipboard(text);
    if (!ok) {
      showAlert?.('Gagal menyalin hasil.', 'error');
      return;
    }

    setCopiedAll(true);
    showAlert?.('Hasil tersalin.', 'sukses');
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopiedAll(false);
    }, 2000);
  }, [formatPlainTextResult, showAlert]);

  // Salin template check-in Study Group (tanpa NIM demi privasi)
  const handleCopyStudyGroupCheckin = useCallback(
    async (grp) => {
      if (!grp || !Array.isArray(grp.anggota)) return;
      triggerHaptic(10);
      const leader = grp.anggota.find((m) => m.isLeader) || grp.anggota[0];
      const memberNames = grp.anggota.map((m, idx) => `${idx + 1}. ${m.nama}`).join('\n');
      const groupTitle = grp.namaKelompok || `Kelompok ${grp.nomor}`;
      const template = [
        `*CHECK-IN ${groupTitle.toUpperCase()} — ${auditInfo?.judul || kodeKelas}*`,
        leader ? `Koordinator: ${leader.nama}` : '',
        '',
        '*Anggota:*',
        memberNames,
        '',
        'Topik / Target minggu ini:',
        '- [ ] ',
        'Jadwal diskusi berikutnya:',
      ]
        .filter((line, idx) => line !== '' || idx === 2 || idx === 4)
        .join('\n');

      const ok = await copyToClipboard(template);
      if (!ok) {
        showAlert?.('Gagal menyalin template check-in.', 'error');
        return;
      }

      const key = String(grp.nomor);
      setCopiedGroupKey(key);
      showAlert?.(`Template ${groupTitle} tersalin.`, 'sukses');
      if (groupCopyTimerRef.current) window.clearTimeout(groupCopyTimerRef.current);
      groupCopyTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setCopiedGroupKey('');
      }, 2000);
    },
    [auditInfo?.judul, kodeKelas, showAlert]
  );

  const handleExportCsv = useCallback(() => {
    if (groups.length === 0) return;
    triggerHaptic(10);

    const header = ['Kelompok', 'Peran', 'NIM', 'Nama Mahasiswa', 'Kode Audit'];
    const rows = [header.map(escapeCsvCell).join(',')];

    groups.forEach((g) => {
      g.anggota.forEach((m) => {
        rows.push(
          [
            g.namaKelompok || `Kelompok ${g.nomor}`,
            m.isLeader ? 'Ketua' : 'Anggota',
            formatVisibleNim(m.nim) || '-',
            m.nama,
            auditInfo?.hash || '-',
          ]
            .map(escapeCsvCell)
            .join(',')
        );
      });
    });

    const csvContent = '\uFEFF' + rows.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `kelompok-${kodeKelas.toLowerCase()}-${auditInfo?.hash || 'export'}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showAlert?.('CSV diunduh.', 'sukses');
  }, [groups, auditInfo, kodeKelas, formatVisibleNim, showAlert]);

  const handleExportPng = useCallback(() => {
    if (groups.length === 0) return;
    triggerHaptic(10);

    const width = 1080;
    const pad = 44;
    const cols = groups.length === 1 ? 1 : 2;
    const gap = 24;
    const colW = (width - pad * 2 - gap * (cols - 1)) / cols;
    const headerH = 148;
    const cardHeaderH = 48;
    const rowH = 38;
    const cardPadBottom = 16;

    const rowHeights = [];
    for (let i = 0; i < groups.length; i += cols) {
      const slice = groups.slice(i, i + cols);
      const maxMembers = Math.max(...slice.map((g) => g.anggota.length), 1);
      rowHeights.push(cardHeaderH + maxMembers * rowH + cardPadBottom);
    }

    const totalBodyH =
      rowHeights.reduce((sum, h) => sum + h, 0) + Math.max(0, rowHeights.length - 1) * gap;
    const height = headerH + pad + totalBodyH + pad + 36;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      showAlert?.('Gagal membuat gambar PNG.', 'error');
      return;
    }

    // Latar belakang gelap Obsidian
    ctx.fillStyle = '#050914';
    ctx.fillRect(0, 0, width, height);

    // Header banner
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

    const headerInnerW = width - pad * 2;
    ctx.fillStyle = '#38BDF8';
    ctx.font = '800 18px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(
      `PORTAL ${kodeKelas} • PEMBAGIAN KELOMPOK`,
      pad,
      46,
      auditInfo?.hash ? headerInnerW - 210 : headerInnerW
    );

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 30px system-ui, -apple-system, sans-serif';
    ctx.fillText(
      String(auditInfo?.judul || 'Pembagian Kelompok').slice(0, 56),
      pad,
      88,
      headerInnerW
    );

    ctx.fillStyle = '#CBD5E1';
    ctx.font = '600 16px system-ui, -apple-system, sans-serif';
    ctx.fillText(
      `${groups.length} Kelompok • ${auditInfo?.totalPeserta || 0} Peserta • ${formatWibTimestamp(
        auditInfo?.timestamp
      )}`,
      pad,
      120,
      headerInnerW
    );

    if (auditInfo?.hash) {
      ctx.textAlign = 'right';
      ctx.fillStyle = '#93C5FD';
      ctx.font = '700 18px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`#${auditInfo.hash}`, width - pad, 46, 196);
      ctx.textAlign = 'left';
    }

    // Grid kartu kelompok (dengan maxWidth agar teks panjang tidak saling bertabrakan)
    let curY = headerH + pad;
    for (let r = 0; r < rowHeights.length; r += 1) {
      const cardH = rowHeights[r];
      for (let c = 0; c < cols; c += 1) {
        const grp = groups[r * cols + c];
        if (!grp) continue;

        const x = pad + c * (colW + gap);
        drawRoundedRect(ctx, x, curY, colW, cardH, 18);
        ctx.fillStyle = '#0F172A';
        ctx.fill();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Header kartu
        ctx.fillStyle = '#16223A';
        drawRoundedRect(ctx, x + 1, curY + 1, colW - 2, cardHeaderH - 2, 16);
        ctx.fill();

        const headerCountReserve = 76;
        ctx.fillStyle = '#38BDF8';
        ctx.font = '800 18px system-ui, -apple-system, sans-serif';
        ctx.fillText(
          String(grp.namaKelompok || `Kelompok ${grp.nomor}`).slice(0, 32),
          x + 20,
          curY + 30,
          Math.max(100, colW - 40 - headerCountReserve)
        );

        ctx.textAlign = 'right';
        ctx.fillStyle = '#94A3B8';
        ctx.font = '700 14px system-ui, -apple-system, sans-serif';
        ctx.fillText(`${grp.anggota.length} org`, x + colW - 20, curY + 30, 68);
        ctx.textAlign = 'left';

        // Daftar anggota
        grp.anggota.forEach((m, mIdx) => {
          const itemY = curY + cardHeaderH + 24 + mIdx * rowH;
          const visibleNim = formatVisibleNim(m.nim);
          const leaderTag = m.isLeader ? ' ★ Ketua' : '';
          const rightReserve = leaderTag ? 92 : visibleNim ? 148 : 0;
          const nameMaxW = Math.max(120, colW - 40 - rightReserve);

          ctx.fillStyle = '#F8FAFC';
          ctx.font = m.isLeader
            ? '800 16px system-ui, -apple-system, sans-serif'
            : '600 15px system-ui, -apple-system, sans-serif';
          ctx.fillText(
            `${mIdx + 1}. ${String(m.nama).slice(0, 40)}`,
            x + 20,
            itemY,
            nameMaxW
          );

          if (leaderTag) {
            ctx.textAlign = 'right';
            ctx.fillStyle = '#38BDF8';
            ctx.font = '800 13px system-ui, -apple-system, sans-serif';
            ctx.fillText(leaderTag, x + colW - 20, itemY, 84);
            ctx.textAlign = 'left';
          } else if (visibleNim) {
            ctx.textAlign = 'right';
            ctx.fillStyle = '#94A3B8';
            ctx.font = '600 13px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.fillText(visibleNim, x + colW - 20, itemY, 136);
            ctx.textAlign = 'left';
          }
        });
      }
      curY += cardH + gap;
    }

    ctx.fillStyle = '#64748B';
    ctx.font = '600 13px system-ui, -apple-system, sans-serif';
    ctx.fillText(
      `Portal ${kodeKelas} • ${PORTAL_IDENTITY.shortLabel}`,
      pad,
      height - 18,
      headerInnerW
    );

    const link = document.createElement('a');
    link.download = `kelompok-${kodeKelas.toLowerCase()}-${auditInfo?.hash || 'export'}.png`;
    link.href = canvas.toDataURL('image/png');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showAlert?.('PNG diunduh.', 'sukses');
  }, [groups, auditInfo, kodeKelas, formatVisibleNim, showAlert]);

  const broadcastLocalMutation = useCallback(
    (type, record, id) => {
      const targetId = String(id || record?.id || '');
      markLocalMutationId(targetId);

      if (typeof ctxSyncLocalRandomizerMutation === 'function') {
        ctxSyncLocalRandomizerMutation({ type, record, id: targetId });
      } else {
        if ((type === 'INSERT' || type === 'UPDATE') && record) {
          setStandaloneHistory((prev) => {
            const next = mergeRandomizerHistoryList(prev, record, MAX_RANDOMIZER_HISTORY);
            writeLocalHistoryCache(next);
            return next;
          });
        } else if (type === 'DELETE' && targetId) {
          setStandaloneHistory((prev) => {
            const next = removeRandomizerHistoryItem(prev, targetId);
            writeLocalHistoryCache(next);
            return next;
          });
        }
        emitPortalEvent(RANDOMIZER_EVENT_NAME, {
          type,
          id: targetId,
          record: record || null,
          source: 'local',
          ts: Date.now(),
        });
      }
    },
    [markLocalMutationId, ctxSyncLocalRandomizerMutation]
  );

  const handleSaveHistory = useCallback(async () => {
    if (!isAdmin) {
      showAlert?.('Khusus admin.', 'error');
      return;
    }
    if (!isOnline) {
      showAlert?.('Offline. Simpan saat koneksi aktif.', 'warning');
      return;
    }
    if (
      !isSupabaseConfigured ||
      groups.length === 0 ||
      !auditInfo ||
      savingRef.current ||
      savingHistory
    ) {
      return;
    }
    if (!actionRateLimiterRef.current.tryAcquire()) return;

    const payload = buildRandomizerPayload(auditInfo.judul, groups);
    if (!payload) {
      showAlert?.('Data kelompok tidak valid.', 'error');
      return;
    }

    savingRef.current = true;
    setSavingHistory(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized || !authCheck.isSuperAdmin) {
        showAlert?.('Sesi admin berakhir. Masuk ulang.', 'error');
        return;
      }

      const { data: insertedRow, error } = await supabase
        .from('riwayat_randomizer')
        .insert([payload])
        .select(HISTORY_SELECT_COLUMNS)
        .single();

      if (error || !insertedRow) {
        throw error || new Error('42501');
      }

      const normalized = normalizeRandomizerRecord(insertedRow);
      if (!normalized) {
        throw new Error('INVALID_RECORD');
      }

      triggerHaptic(10);
      broadcastLocalMutation('INSERT', normalized, normalized.id);
      if (isMountedRef.current) {
        applyArchiveToActiveView(normalized);
        triggerLiveHighlight(normalized.id, 'Tersimpan', 'INSERT');
      }
      showAlert?.('Arsip disimpan live.', 'sukses');
    } catch (err) {
      if (isMountedRef.current) {
        showAlert?.(mapSupabaseError(err, 'Gagal menyimpan arsip.'), 'error');
      }
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSavingHistory(false);
    }
  }, [
    isAdmin,
    isOnline,
    groups,
    auditInfo,
    savingHistory,
    broadcastLocalMutation,
    applyArchiveToActiveView,
    triggerLiveHighlight,
    showAlert,
  ]);

  const handleStartEditHistory = useCallback((item) => {
    setEditingHistoryId(item.id);
    setEditHistoryTitle(item.judul || '');
  }, []);

  const handleSaveEditHistory = useCallback(
    async (item) => {
      if (!isAdmin || !item?.id || !isSupabaseConfigured || editingRef.current) return;
      if (!isOnline) {
        showAlert?.('Offline. Simpan saat koneksi aktif.', 'warning');
        return;
      }
      const cleanJudul = sanitizeText(editHistoryTitle, 120);
      if (!cleanJudul) {
        showAlert?.('Judul arsip wajib diisi.', 'error');
        return;
      }
      if (cleanJudul === item.judul) {
        setEditingHistoryId('');
        setEditHistoryTitle('');
        return;
      }
      if (!actionRateLimiterRef.current.tryAcquire()) return;

      editingRef.current = true;
      setSavingEditId(item.id);
      try {
        const authCheck = await verifyAuthorizedAdmin(supabase);
        if (!authCheck.authorized || !authCheck.isSuperAdmin) {
          showAlert?.('Sesi admin berakhir. Masuk ulang.', 'error');
          return;
        }

        const { data: updatedRow, error } = await supabase
          .from('riwayat_randomizer')
          .update({ judul: cleanJudul })
          .eq('id', item.id)
          .select(HISTORY_SELECT_COLUMNS)
          .single();

        if (error || !updatedRow) {
          throw error || new Error('42501');
        }

        const normalized = normalizeRandomizerRecord(updatedRow);
        if (!normalized) throw new Error('INVALID_RECORD');

        triggerHaptic(10);
        broadcastLocalMutation('UPDATE', normalized, normalized.id);
        if (isMountedRef.current) {
          if (activeStateRef.current.activeHistoryId === normalized.id) {
            applyArchiveToActiveView(normalized);
          }
          setEditingHistoryId('');
          setEditHistoryTitle('');
          triggerLiveHighlight(normalized.id, 'Diperbarui', 'UPDATE');
        }
        showAlert?.('Judul arsip diperbarui.', 'sukses');
      } catch (err) {
        if (isMountedRef.current) {
          showAlert?.(mapSupabaseError(err, 'Gagal memperbarui arsip.'), 'error');
        }
      } finally {
        editingRef.current = false;
        if (isMountedRef.current) setSavingEditId('');
      }
    },
    [
      isAdmin,
      isOnline,
      editHistoryTitle,
      broadcastLocalMutation,
      applyArchiveToActiveView,
      triggerLiveHighlight,
      showAlert,
    ]
  );

  const executeDeleteHistory = useCallback(
    async (id) => {
      if (!isAdmin || !id || !isSupabaseConfigured || deletingRef.current) return;
      if (!isOnline) {
        showAlert?.('Offline. Hapus saat koneksi aktif.', 'warning');
        return;
      }
      if (!actionRateLimiterRef.current.tryAcquire()) return;

      deletingRef.current = true;
      setDeletingHistoryId(id);
      try {
        const authCheck = await verifyAuthorizedAdmin(supabase);
        if (!authCheck.authorized || !authCheck.isSuperAdmin) {
          showAlert?.('Sesi admin berakhir. Masuk ulang.', 'error');
          return;
        }

        const { data: deletedRows, error } = await supabase
          .from('riwayat_randomizer')
          .delete()
          .eq('id', id)
          .select('id');

        if (error || !deletedRows || deletedRows.length === 0) {
          throw error || new Error('42501');
        }

        triggerHaptic(10);
        broadcastLocalMutation('DELETE', null, id);
        if (isMountedRef.current && activeStateRef.current.activeHistoryId === id) {
          const remaining = removeRandomizerHistoryItem(activeStateRef.current.historyList, id);
          if (remaining.length > 0) {
            applyArchiveToActiveView(remaining[0]);
          } else {
            setGroups([]);
            setAuditInfo(null);
            setActiveHistoryId('');
          }
        }
        showAlert?.('Arsip dihapus.', 'sukses');
      } catch (err) {
        if (isMountedRef.current) {
          showAlert?.(mapSupabaseError(err, 'Gagal menghapus arsip.'), 'error');
        }
      } finally {
        deletingRef.current = false;
        if (isMountedRef.current) setDeletingHistoryId('');
      }
    },
    [isAdmin, isOnline, broadcastLocalMutation, applyArchiveToActiveView, showAlert]
  );

  const handleRequestDeleteHistory = useCallback(
    (item) => {
      if (!isAdmin || !item?.id) return;
      if (typeof showConfirm === 'function') {
        showConfirm(
          'Hapus arsip kelompok ini secara permanen?',
          () => executeDeleteHistory(item.id),
          {
            title: 'Hapus Arsip?',
            variant: 'danger',
            targetLabel: item.judul || 'Pembagian Kelompok',
            confirmText: 'Hapus',
            requireAck: false,
          }
        );
      } else {
        executeDeleteHistory(item.id);
      }
    },
    [isAdmin, showConfirm, executeDeleteHistory]
  );

  const handleLoadHistoryItem = useCallback(
    (item) => {
      const normalized = normalizeRandomizerRecord(item);
      if (!normalized || normalized.groups.length === 0) return;

      applyArchiveToActiveView(normalized);
      setLiveBanner(null);
      showAlert?.('Arsip dibuka.', 'sukses');
    },
    [applyArchiveToActiveView, showAlert]
  );

  const statusMeta =
    realtimeStatus === 'live'
      ? {
          label: 'Live',
          cls: 'bg-[#0B2A24] text-[#34D399] border-[#145343]',
          dotCls: 'bg-[#34D399] glow-dot-emerald',
        }
      : realtimeStatus === 'connecting' || realtimeStatus === 'reconnecting'
      ? {
          label: 'Sinkron...',
          cls: 'bg-[#2C210B] text-[#FBBF24] border-[#5C4312]',
          dotCls: 'bg-[#FBBF24] glow-dot-amber',
        }
      : {
          label: 'Offline',
          cls: 'bg-[#32121F] text-[#FB7185] border-[#6B1D39]',
          dotCls: 'bg-[#FB7185]',
        };

  return (
    <div className="max-w-5xl mx-auto space-y-5 animate-fade-in">
      {/* Header — Obsidian */}
      <div className="hero-pattern hero-glow-border rounded-2xl p-5 sm:p-6 text-white relative overflow-hidden">
        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-[#38BDF8] bg-[#0C2538] border border-[#154C73] px-2.5 py-0.5 rounded-full">
                <ShieldCheck className="w-3 h-3" />
                <span>{kodeKelas} · CSPRNG</span>
              </span>

              <span
                role="status"
                aria-live="polite"
                title={realtimeStatus === 'live' ? 'Live' : 'Segarkan'}
                className={`inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full border ${statusMeta.cls}`}
              >
                {realtimeStatus === 'offline' ? (
                  <WifiOff className="w-3 h-3" />
                ) : (
                  <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dotCls}`} />
                )}
                <span>{statusMeta.label}</span>
              </span>
            </div>

            <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight mt-2">
              Acak Kelompok
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-extrabold text-[#38BDF8] bg-[#16223A] border border-[#24324B] px-3 py-2 rounded-xl tabular-nums">
              {activeParticipants.length}/{students.length} Peserta
            </span>

            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={refreshing || !isOnline}
              title="Segarkan"
              aria-label="Segarkan peserta dan arsip"
              className="btn-hero-solid w-10 h-10 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-4 h-4 ${refreshing ? 'animate-spin text-[#38BDF8]' : ''}`}
              />
            </button>
          </div>
        </div>
      </div>

      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="badge-warning px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>Offline. Pengacakan lokal tetap tersedia; penyimpanan arsip menunggu koneksi.</span>
        </div>
      )}

      {/* Bar Kontrol Konfigurasi */}
      <div className="surface-widget rounded-2xl p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5">
            <label
              htmlFor={sessionTitleId}
              className="block text-xs font-extrabold text-[var(--text-secondary)] mb-1"
            >
              Judul Sesi
            </label>
            <input
              id={sessionTitleId}
              type="text"
              maxLength={100}
              value={sessionTitle}
              onChange={(e) => setSessionTitle(e.target.value)}
              placeholder="Mis. Proyek Web"
              className="w-full min-h-[42px] px-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
            />
          </div>

          <div className="md:col-span-4">
            <span className="block text-xs font-extrabold text-[var(--text-secondary)] mb-1">
              Metode
            </span>
            <div className="segmented-control grid grid-cols-2 w-full" role="group">
              <button
                type="button"
                aria-pressed={splitMode === 'byGroupCount'}
                onClick={() => setSplitMode('byGroupCount')}
                className={`min-h-[38px] py-1.5 px-2 rounded-lg text-xs font-extrabold transition-colors duration-150 cursor-pointer ${
                  splitMode === 'byGroupCount'
                    ? 'bg-[var(--accent-royal)] text-white glow-density-active'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Jumlah
              </button>
              <button
                type="button"
                aria-pressed={splitMode === 'byGroupSize'}
                onClick={() => setSplitMode('byGroupSize')}
                className={`min-h-[38px] py-1.5 px-2 rounded-lg text-xs font-extrabold transition-colors duration-150 cursor-pointer ${
                  splitMode === 'byGroupSize'
                    ? 'bg-[var(--accent-royal)] text-white glow-density-active'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Per Kelompok
              </button>
            </div>
          </div>

          <div className="md:col-span-3">
            <label
              htmlFor={targetInputId}
              className="block text-xs font-extrabold text-[var(--text-secondary)] mb-1"
            >
              {splitMode === 'byGroupCount' ? 'Total Kelompok' : 'Maks. Anggota'}
            </label>
            {splitMode === 'byGroupCount' ? (
              <input
                id={targetInputId}
                type="number"
                min={2}
                max={Math.max(2, activeParticipants.length)}
                value={groupCount}
                onChange={(e) => setGroupCount(e.target.value)}
                className="w-full min-h-[42px] px-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm font-extrabold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] tabular-nums transition-colors duration-150"
              />
            ) : (
              <input
                id={targetInputId}
                type="number"
                min={1}
                max={Math.max(2, activeParticipants.length)}
                value={groupSize}
                onChange={(e) => setGroupSize(e.target.value)}
                className="w-full min-h-[42px] px-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm font-extrabold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] tabular-nums transition-colors duration-150"
              />
            )}
          </div>
        </div>

        <div className="pt-3 border-t border-[var(--border-widget)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <label className="min-h-[40px] inline-flex items-center gap-2 text-xs font-bold text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoLeader}
                onChange={(e) => setAutoLeader(e.target.checked)}
                className="rounded border-[var(--border-strong)] accent-[var(--accent-royal)] focus:ring-[var(--accent-royal)]"
              />
              <span>Tunjuk Ketua</span>
            </label>

            <button
              type="button"
              aria-expanded={participantDrawerOpen}
              onClick={() => setParticipantDrawerOpen((prev) => !prev)}
              className="btn-ghost min-h-[40px] px-3 py-1.5 text-xs tabular-nums"
            >
              <UserCheck className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
              <span>
                Peserta ({activeParticipants.length}/{students.length})
              </span>
            </button>

            {distributionSummary && (
              <span
                aria-live="polite"
                className="badge-indigo text-[10.5px] font-bold px-2.5 py-1 rounded-full tabular-nums"
              >
                {distributionSummary.label}
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={loadingRoster || activeParticipants.length < 2}
            onClick={handleGenerateGroups}
            className="btn-primary tactile-btn min-h-[42px] px-5 py-2.5 text-xs font-extrabold shrink-0"
          >
            <Shuffle className="w-4 h-4" />
            <span>Acak Sekarang</span>
          </button>
        </div>

        {/* Panel Filter Peserta */}
        {participantDrawerOpen && (
          <div className="surface-sub p-4 rounded-xl space-y-3 animate-fade-in">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  inputMode="search"
                  maxLength={80}
                  value={participantSearch}
                  aria-label="Cari peserta berdasarkan nama atau NIM"
                  onChange={(e) => setParticipantSearch(e.target.value)}
                  placeholder="Cari nama atau NIM..."
                  className="w-full min-h-[40px] pl-8 pr-9 py-1.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                />
                {participantSearch && (
                  <button
                    type="button"
                    onClick={() => setParticipantSearch('')}
                    aria-label="Hapus pencarian peserta"
                    className="w-8 h-8 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setExcludedIds(new Set())}
                  className="btn-ghost min-h-[38px] px-3 py-1.5 text-[11px]"
                >
                  Pilih Semua
                </button>
                <button
                  type="button"
                  onClick={() => setExcludedIds(new Set(students.map((s) => s.id)))}
                  className="btn-ghost min-h-[38px] px-3 py-1.5 text-[11px] text-[var(--text-muted)]"
                >
                  Kosongkan
                </button>
              </div>
            </div>

            <span className="sr-only" aria-live="polite">
              {filteredDrawerStudents.length} peserta ditampilkan
            </span>

            {loadingRoster ? (
              <div className="space-y-2" aria-hidden="true">
                <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
                <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
              </div>
            ) : filteredDrawerStudents.length === 0 ? (
              <div className="empty-line-compact px-1">
                <span className="inline-flex items-center gap-1.5">
                  <UserCheck className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                  <span>
                    {students.length === 0 ? 'Daftar peserta kosong.' : 'Peserta tidak ditemukan.'}
                  </span>
                </span>
              </div>
            ) : (
              <div className="max-h-60 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-1.5 pr-1">
                {filteredDrawerStudents.map((s, idx) => {
                  const included = !excludedIds.has(s.id);
                  const shownNim = formatVisibleNim(s.nim);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      aria-pressed={included}
                      onClick={() => toggleExcludeStudent(s.id)}
                      className={`min-h-[44px] px-2.5 py-2 rounded-xl border text-left flex items-center gap-2 transition-colors duration-150 cursor-pointer ${
                        included
                          ? 'bg-[var(--surface-1)] border-[var(--accent-royal-border)] text-[var(--text-primary)]'
                          : 'bg-[var(--bg-muted)] border-[var(--border-widget)] text-[var(--text-muted)]'
                      }`}
                    >
                      {included ? (
                        <CheckSquare className="w-3.5 h-3.5 text-[var(--accent-royal)] shrink-0" />
                      ) : (
                        <Square className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-extrabold truncate">
                          {idx + 1}. {s.nama}
                        </p>
                        <span className="text-[10.5px] font-mono text-[var(--text-muted)] truncate tabular-nums block mt-0.5">
                          {shownNim || 'Tanpa NIM'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Hasil Pembagian Kelompok Aktif */}
      {groups.length > 0 && (
        <div
          className={`space-y-4 animate-fade-in ${
            liveBanner && liveBanner.id === activeHistoryId
              ? 'ring-2 ring-[var(--accent-royal-border)] rounded-2xl p-2 sm:p-2.5 bg-[var(--accent-royal-soft)]'
              : ''
          }`}
        >
          <div className="surface-widget rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-extrabold text-[var(--text-primary)] truncate">
                  {auditInfo?.judul}
                </h3>

                {auditInfo?.hash && (
                  <span className="badge-indigo text-[10px] font-mono font-extrabold px-2 py-0.5 rounded-full">
                    #{auditInfo.hash}
                  </span>
                )}

                {!auditInfo?.isSavedArchive && (
                  <span className="badge-warning text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                    Preview
                  </span>
                )}

                {liveBanner && liveBanner.id === activeHistoryId && (
                  <span className="badge-success inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full animate-fade-in">
                    <Sparkles className="w-3 h-3" />
                    <span>{liveBanner.label}</span>
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)] font-semibold">
                <span className="tabular-nums">
                  {formatWibTimestamp(auditInfo?.timestamp)} · {auditInfo?.totalPeserta} peserta
                </span>

                {stashedPreview && (
                  <button
                    type="button"
                    onClick={handleRestoreStashedPreview}
                    className="inline-flex items-center gap-1 text-[var(--accent-royal)] font-extrabold hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Kembalikan Preview</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopyAll}
                className={`${copiedAll ? 'btn-success' : 'btn-ghost'} min-h-[40px] px-3 py-2 text-xs`}
              >
                {copiedAll ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                )}
                <span>{copiedAll ? 'Tersalin' : 'Salin'}</span>
              </button>

              <button
                type="button"
                onClick={handleExportPng}
                title="Unduh gambar PNG"
                className="btn-ghost min-h-[40px] px-3 py-2 text-xs"
              >
                <ImageIcon className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                <span>PNG</span>
              </button>

              <button
                type="button"
                onClick={handleExportCsv}
                className="btn-ghost min-h-[40px] px-3 py-2 text-xs"
              >
                <Download className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                <span>CSV</span>
              </button>

              {isAdmin && (
                <button
                  type="button"
                  disabled={savingHistory || !isOnline}
                  onClick={handleSaveHistory}
                  className="btn-success tactile-btn min-h-[40px] px-3.5 py-2 text-xs font-extrabold"
                >
                  {savingHistory ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>{savingHistory ? 'Menyimpan...' : 'Simpan'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {groups.map((grp) => (
              <div
                key={grp.nomor}
                className="surface-widget rounded-2xl overflow-hidden flex flex-col hover:border-[var(--accent-royal-border)] transition-colors duration-150"
              >
                <div className="px-4 py-3 bg-[var(--surface-sub)] border-b border-[var(--border-widget)] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-6 h-6 rounded-lg badge-info text-xs font-extrabold inline-flex items-center justify-center tabular-nums shrink-0">
                      {grp.nomor}
                    </span>
                    <span className="text-xs font-extrabold text-[var(--text-primary)] tracking-wide truncate">
                      {grp.namaKelompok || `Kelompok ${grp.nomor}`}
                    </span>
                  </div>
                  <span className="text-[11px] font-bold text-[var(--text-muted)] tabular-nums shrink-0">
                    {grp.anggota.length} org
                  </span>
                </div>

                <ul className="divide-y divide-[var(--border-widget)] p-2.5 flex-1 bg-transparent">
                  {grp.anggota.map((m, idx) => {
                    const shownNim = formatVisibleNim(m.nim);
                    return (
                      <li
                        key={`${grp.nomor}-${m.id || idx}`}
                        className="px-2 py-2 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                            {idx + 1}. {m.nama}
                          </p>
                          {shownNim && (
                            <p className="text-[10.5px] font-mono text-[var(--text-muted)] pl-3.5 tabular-nums">
                              {shownNim}
                            </p>
                          )}
                        </div>

                        {m.isLeader && (
                          <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0">
                            Ketua
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>

          {/* Pratinjau Study Groups (Feature-Flagged study_groups — default OFF, read-only) */}
          {studyGroupsEnabled && (
            <section
              aria-label="Pratinjau Study Groups"
              className="surface-widget rounded-2xl p-4 sm:p-5 space-y-3 animate-fade-in"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-8 h-8 rounded-lg badge-indigo flex items-center justify-center shrink-0">
                    <Users className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <h4 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
                      Study Groups · Template Check-in
                    </h4>
                    <p className="text-[10.5px] text-[var(--text-muted)]">
                      Pratinjau read-only dari pembagian kelompok aktif
                    </p>
                  </div>
                </div>
                <span className="badge-indigo text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0">
                  Eksperimental
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {groups.map((grp) => {
                  const key = String(grp.nomor);
                  const leader = grp.anggota.find((m) => m.isLeader) || grp.anggota[0];
                  const isCopied = copiedGroupKey === key;
                  return (
                    <div
                      key={`sg-${key}`}
                      className="surface-sub p-3 rounded-xl flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                          {grp.namaKelompok || `Kelompok ${grp.nomor}`}
                        </p>
                        <p className="text-[10.5px] text-[var(--text-muted)] truncate tabular-nums">
                          {leader ? `PJ: ${leader.nama}` : `${grp.anggota.length} anggota`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopyStudyGroupCheckin(grp)}
                        className={`${
                          isCopied ? 'btn-success' : 'btn-ghost'
                        } min-h-[38px] px-2.5 py-1.5 text-[11px] shrink-0`}
                      >
                        {isCopied ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <Copy className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                        )}
                        <span>{isCopied ? 'Tersalin' : 'Check-in'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>

              <p className="text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                Template disalin tanpa NIM. Ruang diskusi kelompok privat terisolasi RLS belum diaktifkan dan memerlukan migrasi tabel terpisah.
              </p>
            </section>
          )}
        </div>
      )}

      {/* Arsip Pembagian Tersimpan */}
      <div className="surface-widget rounded-2xl p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--text-primary)]">
            <History className="w-4 h-4 text-[var(--accent-cyan)]" />
            <span className="tabular-nums">Arsip ({historyList.length})</span>
            {realtimeStatus === 'live' && (
              <span className="badge-success inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full">
                <Radio className="w-3 h-3" />
                <span>Live</span>
              </span>
            )}
          </div>

          {historyList.length > 2 && (
            <div className="relative flex-1 sm:w-52 sm:flex-none">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                inputMode="search"
                maxLength={80}
                value={historySearch}
                aria-label="Cari arsip kelompok"
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Cari judul atau anggota..."
                className="w-full min-h-[40px] pl-8 pr-9 py-1.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
              />
              {historySearch && (
                <button
                  type="button"
                  onClick={() => setHistorySearch('')}
                  aria-label="Hapus pencarian arsip"
                  className="w-8 h-8 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        <span className="sr-only" aria-live="polite">
          {filteredHistoryList.length} arsip kelompok ditampilkan
        </span>

        {loadingHistory ? (
          <div className="space-y-2" aria-hidden="true">
            <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
            <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
          </div>
        ) : filteredHistoryList.length === 0 ? (
          <div className="empty-line-compact px-1">
            <span className="inline-flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <span>
                {historyList.length === 0 ? 'Belum ada arsip.' : 'Arsip tidak ditemukan.'}
              </span>
            </span>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-widget)]">
            {filteredHistoryList.map((item) => {
              const isSelected = activeHistoryId === item.id;
              const isFresh = highlightedId === item.id;
              const isEditing = editingHistoryId === item.id;

              return (
                <div
                  key={item.id}
                  className={`py-2.5 px-3 -mx-2.5 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-colors duration-150 ${
                    isFresh
                      ? 'bg-[var(--accent-royal-soft)] border border-[var(--accent-royal-border)]'
                      : isSelected
                      ? 'bg-[var(--surface-sub)]'
                      : 'hover:bg-[var(--surface-sub)]'
                  }`}
                >
                  {isEditing ? (
                    <div className="flex items-center gap-1.5 flex-1 min-w-0">
                      <input
                        type="text"
                        maxLength={120}
                        value={editHistoryTitle}
                        aria-label="Edit judul arsip"
                        onChange={(e) => setEditHistoryTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleSaveEditHistory(item);
                          } else if (e.key === 'Escape') {
                            setEditingHistoryId('');
                            setEditHistoryTitle('');
                          }
                        }}
                        className="flex-1 min-w-0 min-h-[40px] px-2.5 py-1.5 bg-[var(--surface-1)] border border-[var(--accent-royal)] rounded-lg text-base sm:text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)]"
                      />
                      <button
                        type="button"
                        disabled={savingEditId === item.id || !isOnline}
                        onClick={() => handleSaveEditHistory(item)}
                        aria-label="Simpan judul arsip"
                        className="btn-success w-10 h-10 sm:w-9 sm:h-9 p-0 shrink-0"
                      >
                        {savingEditId === item.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Check className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingHistoryId('');
                          setEditHistoryTitle('');
                        }}
                        aria-label="Batal edit judul"
                        className="btn-ghost w-10 h-10 sm:w-9 sm:h-9 p-0 shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleLoadHistoryItem(item)}
                        aria-label={`Buka arsip ${item.judul || 'Pembagian Kelompok'}`}
                        className="group flex-1 min-w-0 flex items-center justify-between gap-2 text-left rounded-lg py-0.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-extrabold text-[var(--text-primary)] group-hover:text-[var(--accent-royal)] transition-colors duration-150 truncate">
                              {item.judul || 'Pembagian Kelompok'}
                            </span>
                            {item.audit_hash && (
                              <span className="badge-indigo text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-full">
                                #{item.audit_hash}
                              </span>
                            )}
                            {isFresh && (
                              <span className="badge-success text-[10px] font-extrabold px-1.5 py-0.5 rounded-full">
                                Baru
                              </span>
                            )}
                            {isSelected && (
                              <span className="bg-[var(--accent-royal)] text-white text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                                Tampil
                              </span>
                            )}
                          </div>

                          <p className="text-[11px] text-[var(--text-muted)] tabular-nums mt-0.5">
                            {item.jumlah_kelompok} kelompok · {item.total_peserta} peserta ·{' '}
                            {formatWibTimestamp(item.created_at)}
                          </p>
                        </div>

                        <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--accent-royal)] group-hover:translate-x-0.5 transition-transform duration-150 shrink-0" />
                      </button>

                      {isAdmin && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => handleStartEditHistory(item)}
                            title="Ubah judul"
                            aria-label={`Ubah judul ${item.judul || 'arsip'}`}
                            className="badge-warning w-10 h-10 sm:w-9 sm:h-9 rounded-xl flex items-center justify-center transition-transform duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            disabled={deletingHistoryId === item.id || !isOnline}
                            onClick={() => handleRequestDeleteHistory(item)}
                            title="Hapus arsip"
                            aria-label={`Hapus arsip ${item.judul || 'kelompok'}`}
                            className="badge-danger w-10 h-10 sm:w-9 sm:h-9 rounded-xl flex items-center justify-center transition-transform duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
                          >
                            {deletingHistoryId === item.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}