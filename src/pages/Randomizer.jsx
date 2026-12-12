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
  PORTAL_EVENTS,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  onPortalEvent,
  readSecureStorageJson,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  writeSecureStorageJson,
} from '../utils/portalUtils';
import {
  Check,
  CheckSquare,
  Copy,
  Download,
  History,
  Loader2,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Shuffle,
  Square,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';

const ROSTER_CACHE_KEY = 'sifp013_randomizer_roster_v3';
const HISTORY_CACHE_KEY = 'sifp013_randomizer_history_v3';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const RANDOMIZER_EVENT_NAME =
  PORTAL_EVENTS.RANDOMIZER_UPDATED || 'sifp013-randomizer-updated';

const MAHASISWA_ROSTER_COLUMNS = 'id, no, nim, nama';
const HISTORY_SELECT_COLUMNS = 'id, judul, groups, created_at';

function sanitizeText(val, maxLen = 200) {
  return sanitizePlainText(val, { maxLen });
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

function normalizeHistoryItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  if (item.id === null || item.id === undefined) return null;

  const rawGroups = Array.isArray(item.groups) ? item.groups : [];

  const normalizedGroups = rawGroups.map((g, idx) => {
    const anggotaList = Array.isArray(g?.anggota) ? g.anggota : [];
    const nomor = Number(g?.nomor) || idx + 1;
    return {
      nomor,
      namaKelompok: sanitizeText(g?.namaKelompok || `Kelompok ${nomor}`, 60),
      anggota: anggotaList.map((m, mIdx) => ({
        id: String(m?.id ?? m?.nim ?? `${nomor}-${mIdx}`),
        nama: sanitizeText(m?.nama || '', 140),
        nim: sanitizeText(m?.nim ?? '', 40),
        isLeader: Boolean(m?.isLeader),
      })),
    };
  });

  const totalPeserta = normalizedGroups.reduce((sum, g) => sum + g.anggota.length, 0);

  return {
    id: String(item.id),
    judul: sanitizeText(item.judul || 'Pembagian Kelompok', 120),
    jumlah_kelompok: normalizedGroups.length,
    total_peserta: totalPeserta,
    audit_hash: sanitizeText(item.audit_hash || '', 24),
    groups: normalizedGroups,
    created_at: item.created_at || null,
  };
}

function readHistoryCache() {
  const raw = readSecureStorageJson(HISTORY_CACHE_KEY, null);
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map(normalizeHistoryItem).filter(Boolean);
  }
  if (typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.items)) {
    if (raw.cachedAt && Date.now() - Number(raw.cachedAt) > CACHE_TTL_MS) return [];
    return raw.items.map(normalizeHistoryItem).filter(Boolean);
  }
  return [];
}

function writeHistoryCache(list) {
  const clean = (Array.isArray(list) ? list : [])
    .map(normalizeHistoryItem)
    .filter(Boolean);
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

// Fallback deterministik FNV-1a 64-bit (tanpa Math.random) bila subtle crypto tidak aktif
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

// Proteksi OWASP CSV Formula Injection (termasuk awalan spasi sebelum =, +, -, @, tab, CR)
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
      second: '2-digit',
      timeZone: 'Asia/Jakarta',
    }).format(d) + ' WIB'
  );
}

function mapSafeRandomizerError(err, fallbackMsg) {
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('row-level security') || msg.includes('permission') || msg.includes('42501')) {
    return `${fallbackMsg} (izin ditolak).`;
  }
  if (msg.includes('network') || msg.includes('fetch') || msg.includes('timeout')) {
    return `${fallbackMsg} (gangguan koneksi).`;
  }
  return fallbackMsg;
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
  const showAlert = propShowAlert || ctxShowAlert || null;
  const aktifSmt = Number(portalCtx?.aktifSmt) || 3;
  const kodeKelas = `${String(aktifSmt).padStart(2, '0')}SIFP013`;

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

  // Hasil Acak & Audit
  const [groups, setGroups] = useState([]);
  const [auditInfo, setAuditInfo] = useState(null);
  const [copiedAll, setCopiedAll] = useState(false);

  // Riwayat Tersimpan
  const [historyList, setHistoryList] = useState(() => readHistoryCache());
  const [savingHistory, setSavingHistory] = useState(false);
  const [deletingHistoryId, setDeletingHistoryId] = useState('');

  const isMountedRef = useRef(true);
  const copyTimerRef = useRef(null);
  const rosterSeqRef = useRef(0);
  const historySeqRef = useRef(0);
  const savingRef = useRef(false);
  const deletingRef = useRef(false);
  const actionRateLimiterRef = useRef(createActionRateLimiter(1200));

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const fetchStudents = useCallback(
    async ({ notify = false } = {}) => {
      if (!isSupabaseConfigured) return;

      const seq = ++rosterSeqRef.current;

      try {
        const { data, error } = await supabase
          .from('mahasiswa')
          .select(MAHASISWA_ROSTER_COLUMNS)
          .order('nama', { ascending: true });

        if (!isMountedRef.current || seq !== rosterSeqRef.current) return;

        if (error) {
          if (notify) {
            showAlert?.('Gagal memuat data mahasiswa.', 'error');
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
            showAlert?.(`${internalOnly.length} mahasiswa dimuat.`, 'sukses');
          }
        }
      } catch {
        if (isMountedRef.current && seq === rosterSeqRef.current && notify) {
          showAlert?.('Gagal memuat data mahasiswa.', 'error');
        }
      } finally {
        if (isMountedRef.current && seq === rosterSeqRef.current) {
          setLoadingRoster(false);
        }
      }
    },
    [showAlert]
  );

  const handleManualRefresh = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    if (!actionRateLimiterRef.current.tryAcquire()) return;

    setRefreshing(true);
    try {
      await fetchStudents({ notify: true });
    } finally {
      if (isMountedRef.current) setRefreshing(false);
    }
  }, [fetchStudents]);

  const fetchHistory = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++historySeqRef.current;

    try {
      const { data, error } = await supabase
        .from('riwayat_randomizer')
        .select(HISTORY_SELECT_COLUMNS)
        .order('created_at', { ascending: false })
        .limit(15);

      if (!isMountedRef.current || seq !== historySeqRef.current) return;

      if (!error && Array.isArray(data)) {
        const normalized = data.map(normalizeHistoryItem).filter(Boolean);
        setHistoryList(normalized);
        writeHistoryCache(normalized);
      }
    } catch {
      // Pertahankan arsip dari cache lokal saat offline
    }
  }, []);

  useEffect(() => {
    fetchStudents();
    fetchHistory();

    const debouncedStudents = createDebouncedFn(() => fetchStudents(), 350);
    const debouncedHistory = createDebouncedFn(() => fetchHistory(), 350);

    const setupChannel = () => {
      if (!isSupabaseConfigured) return null;
      return supabase
        .channel(`public-randomizer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'mahasiswa' },
          debouncedStudents
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'riwayat_randomizer' },
          debouncedHistory
        )
        .subscribe();
    };

    const channel = setupChannel();

    const unsubAnggota = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, debouncedStudents);
    const unsubRandomizer = onPortalEvent(RANDOMIZER_EVENT_NAME, debouncedHistory);

    const handleStorageSync = (e) => {
      if (!isMountedRef.current) return;
      if (e.key === ROSTER_CACHE_KEY) {
        setStudents(readRosterCache());
      } else if (e.key === HISTORY_CACHE_KEY) {
        setHistoryList(readHistoryCache());
      }
    };

    window.addEventListener('storage', handleStorageSync);
    window.addEventListener('sifp013-roster-updated', debouncedStudents);

    return () => {
      debouncedStudents.cancel();
      debouncedHistory.cancel();
      unsubAnggota();
      unsubRandomizer();
      window.removeEventListener('storage', handleStorageSync);
      window.removeEventListener('sifp013-roster-updated', debouncedStudents);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [fetchStudents, fetchHistory]);

  const activeParticipants = useMemo(
    () => students.filter((s) => !excludedIds.has(s.id)),
    [students, excludedIds]
  );

  const filteredDrawerStudents = useMemo(() => {
    const q = deferredParticipantSearch.trim().toLowerCase();
    if (!q) return students;
    return students.filter(
      (s) => s.nama.toLowerCase().includes(q) || s.nim.toLowerCase().includes(q)
    );
  }, [students, deferredParticipantSearch]);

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
    setAuditInfo({
      hash: digest,
      timestamp: timestampIso,
      totalPeserta: pool.length,
      jumlahKelompok: targetGroups,
      judul: sanitizeText(sessionTitle, 100) || `Pembagian (${targetGroups} Kelompok)`,
    });
  }, [activeParticipants, splitMode, groupCount, groupSize, autoLeader, sessionTitle, showAlert]);

  const formatPlainTextResult = useCallback(() => {
    if (groups.length === 0) return '';
    const title = auditInfo?.judul || `Hasil Pembagian Kelompok ${kodeKelas}`;
    const header = [
      `*${title}*`,
      `${kodeKelas} • ${auditInfo?.totalPeserta || 0} mahasiswa`,
      auditInfo?.hash ? `Kode Audit: #${auditInfo.hash}` : '',
      '',
    ]
      .filter(Boolean)
      .join('\n');

    const body = groups
      .map((g) => {
        const lines = g.anggota.map((m, i) => {
          const leaderTag = m.isLeader ? ' (Ketua)' : '';
          const nimTag = m.nim ? ` — ${m.nim}` : '';
          return `${i + 1}. ${m.nama}${nimTag}${leaderTag}`;
        });
        return `*Kelompok ${g.nomor}* (${g.anggota.length} org)\n${lines.join('\n')}`;
      })
      .join('\n\n');

    return `${header}\n${body}`;
  }, [groups, auditInfo, kodeKelas]);

  const handleCopyAll = useCallback(async () => {
    const text = formatPlainTextResult();
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (!ok) {
      showAlert?.('Gagal menyalin hasil.', 'error');
      return;
    }

    setCopiedAll(true);
    showAlert?.('Hasil disalin.', 'sukses');
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopiedAll(false);
    }, 2000);
  }, [formatPlainTextResult, showAlert]);

  const handleExportCsv = useCallback(() => {
    if (groups.length === 0) return;

    const header = ['Kelompok', 'Peran', 'NIM', 'Nama Mahasiswa', 'Kode Audit'];
    const rows = [header.map(escapeCsvCell).join(',')];

    groups.forEach((g) => {
      g.anggota.forEach((m) => {
        rows.push(
          [
            `Kelompok ${g.nomor}`,
            m.isLeader ? 'Ketua' : 'Anggota',
            m.nim || '-',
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
  }, [groups, auditInfo, kodeKelas, showAlert]);

  const handleSaveHistory = useCallback(async () => {
    if (!isAdmin) {
      showAlert?.('Khusus admin.', 'error');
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

    savingRef.current = true;
    setSavingHistory(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Sesi admin berakhir. Masuk ulang.', 'error');
        return;
      }

      const formattedGroups = groups.map((g, idx) => ({
        nomor: Number(g.nomor) || idx + 1,
        namaKelompok: sanitizeText(g.namaKelompok || `Kelompok ${Number(g.nomor) || idx + 1}`, 60),
        anggota: (g.anggota || []).map((m) => ({
          id: sanitizeText(String(m.id || ''), 64),
          nama: sanitizeText(m.nama || '', 140),
          nim: sanitizeText(m.nim || '', 40),
          isLeader: Boolean(m.isLeader),
        })),
      }));

      const payload = {
        judul: sanitizeText(auditInfo.judul, 120),
        groups: formattedGroups,
      };

      const { data: insertedRows, error } = await supabase
        .from('riwayat_randomizer')
        .insert([payload])
        .select('id');

      if (error || !insertedRows || insertedRows.length === 0) {
        throw error || new Error('RLS');
      }

      await fetchHistory();
      emitPortalEvent(RANDOMIZER_EVENT_NAME, payload);
      showAlert?.('Arsip tersimpan.', 'sukses');
    } catch (err) {
      if (isMountedRef.current) {
        showAlert?.(mapSafeRandomizerError(err, 'Gagal menyimpan arsip.'), 'error');
      }
    } finally {
      savingRef.current = false;
      if (isMountedRef.current) setSavingHistory(false);
    }
  }, [isAdmin, groups, auditInfo, savingHistory, fetchHistory, showAlert]);

  const executeDeleteHistory = useCallback(
    async (id) => {
      if (!isAdmin || !id || !isSupabaseConfigured || deletingRef.current) return;
      if (!actionRateLimiterRef.current.tryAcquire()) return;

      deletingRef.current = true;
      setDeletingHistoryId(id);
      try {
        const authCheck = await verifyAuthorizedAdmin(supabase);
        if (!authCheck.authorized) {
          showAlert?.('Sesi admin berakhir. Masuk ulang.', 'error');
          return;
        }

        const { data: deletedRows, error } = await supabase
          .from('riwayat_randomizer')
          .delete()
          .eq('id', id)
          .select('id');

        if (error || !deletedRows || deletedRows.length === 0) {
          throw error || new Error('RLS');
        }

        await fetchHistory();
        emitPortalEvent(RANDOMIZER_EVENT_NAME, { id });
        showAlert?.('Arsip dihapus.', 'sukses');
      } catch (err) {
        if (isMountedRef.current) {
          showAlert?.(mapSafeRandomizerError(err, 'Gagal menghapus arsip.'), 'error');
        }
      } finally {
        deletingRef.current = false;
        if (isMountedRef.current) setDeletingHistoryId('');
      }
    },
    [isAdmin, fetchHistory, showAlert]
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
      const sourceGroups = Array.isArray(item?.groups) ? item.groups : [];
      if (sourceGroups.length === 0) return;

      const restoredGroups = sourceGroups.map((g, idx) => ({
        nomor: Number(g.nomor) || idx + 1,
        namaKelompok: sanitizeText(g.namaKelompok || `Kelompok ${idx + 1}`, 60),
        anggota: Array.isArray(g.anggota) ? g.anggota : [],
      }));

      const totalCount = restoredGroups.reduce((sum, g) => sum + g.anggota.length, 0);

      setGroups(restoredGroups);
      setAuditInfo({
        hash: item.audit_hash || 'ARSIP',
        timestamp: item.created_at,
        totalPeserta: item.total_peserta || totalCount,
        jumlahKelompok: item.jumlah_kelompok || restoredGroups.length,
        judul: item.judul || 'Arsip Kelompok',
      });
      showAlert?.('Arsip dimuat.', 'sukses');
    },
    [showAlert]
  );

  return (
    <div className="max-w-5xl mx-auto space-y-5 animate-fade-in">
      {/* Header Navy & Sky-Blue */}
      <div className="rounded-2xl bg-gradient-to-br from-[#060A14] via-[#0A1326] to-[#111E38] border border-[#38BDF8]/30 p-5 sm:p-6 text-white shadow-md relative overflow-hidden">
        <div className="absolute -right-12 -top-12 w-44 h-44 rounded-full bg-[#38BDF8]/10 blur-2xl pointer-events-none" />

        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-[#7DD3FC] bg-[#38BDF8]/12 border border-[#38BDF8]/35 px-2.5 py-0.5 rounded-full">
              <ShieldCheck className="w-3 h-3 text-[#38BDF8]" />
              <span>{kodeKelas} • CSPRNG Randomizer</span>
            </span>
            <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight mt-2">
              Pembagi Kelompok Kelas
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-extrabold text-[#7DD3FC] bg-white/10 border border-[#38BDF8]/35 px-3 py-2 rounded-xl tabular-nums">
              {activeParticipants.length} / {students.length} Peserta
            </span>

            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={refreshing}
              aria-label="Muat ulang data mahasiswa"
              className="p-2 rounded-xl bg-white/10 hover:bg-white/15 text-[#CBD5E1] hover:text-white border border-white/15 transition-all cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-[#38BDF8]' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Bar Kontrol Konfigurasi */}
      <div className="card-elevated rounded-2xl p-5 border border-[#D3E1F0] bg-white space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          {/* Judul Sesi */}
          <div className="md:col-span-5">
            <label
              htmlFor={sessionTitleId}
              className="block text-xs font-extrabold text-[#0B1324] mb-1"
            >
              Judul Sesi (Opsional)
            </label>
            <input
              id={sessionTitleId}
              type="text"
              maxLength={100}
              value={sessionTitle}
              onChange={(e) => setSessionTitle(e.target.value)}
              placeholder="Contoh: Proyek Rekayasa Web"
              className="w-full px-3.5 py-2.5 bg-[#F3F7FC] focus:bg-white border border-[#B8CCE0] rounded-xl text-xs sm:text-sm text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] transition-all"
            />
          </div>

          {/* Mode Pembagian */}
          <div className="md:col-span-4">
            <span className="block text-xs font-extrabold text-[#0B1324] mb-1">Metode Bagi</span>
            <div className="grid grid-cols-2 p-1 rounded-xl bg-[#E8F0F8] border border-[#D3E1F0]">
              <button
                type="button"
                aria-pressed={splitMode === 'byGroupCount'}
                onClick={() => setSplitMode('byGroupCount')}
                className={`py-1.5 px-2 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                  splitMode === 'byGroupCount'
                    ? 'bg-gradient-to-r from-[#0A1326] to-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/40'
                    : 'text-[#334155] hover:text-[#0B1324]'
                }`}
              >
                Jumlah Kelompok
              </button>
              <button
                type="button"
                aria-pressed={splitMode === 'byGroupSize'}
                onClick={() => setSplitMode('byGroupSize')}
                className={`py-1.5 px-2 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                  splitMode === 'byGroupSize'
                    ? 'bg-gradient-to-r from-[#0A1326] to-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/40'
                    : 'text-[#334155] hover:text-[#0B1324]'
                }`}
              >
                Orang / Kelompok
              </button>
            </div>
          </div>

          {/* Angka Target */}
          <div className="md:col-span-3">
            <label
              htmlFor={targetInputId}
              className="block text-xs font-extrabold text-[#0B1324] mb-1"
            >
              {splitMode === 'byGroupCount' ? 'Target Kelompok' : 'Maks. Anggota'}
            </label>
            {splitMode === 'byGroupCount' ? (
              <input
                id={targetInputId}
                type="number"
                min={2}
                max={Math.max(2, activeParticipants.length)}
                value={groupCount}
                onChange={(e) => setGroupCount(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-[#F3F7FC] focus:bg-white border border-[#B8CCE0] rounded-xl text-sm font-extrabold text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] tabular-nums"
              />
            ) : (
              <input
                id={targetInputId}
                type="number"
                min={1}
                max={Math.max(2, activeParticipants.length)}
                value={groupSize}
                onChange={(e) => setGroupSize(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-[#F3F7FC] focus:bg-white border border-[#B8CCE0] rounded-xl text-sm font-extrabold text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] tabular-nums"
              />
            )}
          </div>
        </div>

        {/* Bar Opsi & Tombol Acak */}
        <div className="pt-3 border-t border-[#E8F0F8] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs font-bold text-[#334155] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoLeader}
                onChange={(e) => setAutoLeader(e.target.checked)}
                className="rounded border-[#B8CCE0] text-[#0EA5E9] focus:ring-[#38BDF8]"
              />
              <span>Tunjuk Ketua</span>
            </label>

            <button
              type="button"
              aria-expanded={participantDrawerOpen}
              onClick={() => setParticipantDrawerOpen((prev) => !prev)}
              className="px-3 py-1.5 rounded-xl bg-[#F3F7FC] hover:bg-[#E8F0F8] text-[#0B1324] border border-[#B8CCE0] text-xs font-extrabold inline-flex items-center gap-1.5 transition-all cursor-pointer tabular-nums"
            >
              <UserCheck className="w-3.5 h-3.5 text-[#0369A1]" />
              <span>
                {participantDrawerOpen ? 'Sembunyikan' : 'Tampilkan'} Peserta (
                {activeParticipants.length}/{students.length})
              </span>
            </button>
          </div>

          <button
            type="button"
            disabled={loadingRoster || activeParticipants.length < 2}
            onClick={handleGenerateGroups}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] disabled:opacity-50 text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold inline-flex items-center justify-center gap-2 transition-all active:scale-[0.98] shadow-sm cursor-pointer"
          >
            <Shuffle className="w-4 h-4 text-[#38BDF8]" />
            <span>Acak Kelompok</span>
          </button>
        </div>

        {/* Panel Data Mahasiswa & Filter Peserta */}
        {participantDrawerOpen && (
          <div className="p-4 rounded-xl bg-[#F3F7FC] border border-[#D3E1F0] space-y-3 animate-fade-in">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  maxLength={80}
                  value={participantSearch}
                  aria-label="Cari peserta berdasarkan nama atau NIM"
                  onChange={(e) => setParticipantSearch(e.target.value)}
                  placeholder="Cari nama atau NIM..."
                  className="w-full pl-8 pr-7 py-1.5 bg-white border border-[#B8CCE0] rounded-lg text-xs text-[#0B1324] focus:outline-none focus:border-[#38BDF8]"
                />
                {participantSearch && (
                  <button
                    type="button"
                    onClick={() => setParticipantSearch('')}
                    aria-label="Hapus pencarian"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setExcludedIds(new Set())}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-[#B8CCE0] text-[11px] font-extrabold text-[#0369A1] cursor-pointer"
                >
                  Pilih Semua
                </button>
                <button
                  type="button"
                  onClick={() => setExcludedIds(new Set(students.map((s) => s.id)))}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-[#B8CCE0] text-[11px] font-extrabold text-[#64748B] cursor-pointer"
                >
                  Kosongkan
                </button>
              </div>
            </div>

            {loadingRoster ? (
              <div className="py-6 flex items-center justify-center gap-2 text-xs font-bold text-[#64748B]">
                <Loader2 className="w-4 h-4 animate-spin text-[#0EA5E9]" />
                <span>Memuat peserta...</span>
              </div>
            ) : filteredDrawerStudents.length === 0 ? (
              <div className="py-6 text-center text-xs font-semibold text-[#64748B] bg-white rounded-xl border border-dashed border-[#B8CCE0]">
                {students.length === 0 ? 'Data mahasiswa kosong.' : 'Mahasiswa tidak ditemukan.'}
              </div>
            ) : (
              <div className="max-h-60 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-1.5 pr-1">
                {filteredDrawerStudents.map((s, idx) => {
                  const included = !excludedIds.has(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      aria-pressed={included}
                      onClick={() => toggleExcludeStudent(s.id)}
                      className={`px-2.5 py-2 rounded-lg border text-left flex items-center gap-2 transition-all cursor-pointer ${
                        included
                          ? 'bg-white border-[#BAE6FD] text-[#0B1324]'
                          : 'bg-[#E8F0F8]/60 border-transparent text-[#64748B] opacity-70'
                      }`}
                    >
                      {included ? (
                        <CheckSquare className="w-3.5 h-3.5 text-[#0EA5E9] shrink-0" />
                      ) : (
                        <Square className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-extrabold truncate">
                          {idx + 1}. {s.nama}
                        </p>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="text-[10.5px] font-mono text-[#475569] truncate">
                            {s.nim || 'Tanpa NIM'}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Hasil Pembagian Kelompok */}
      {groups.length > 0 && (
        <div className="space-y-4 animate-fade-in">
          {/* Bar Aksi & Kode Audit */}
          <div className="rounded-2xl p-4 bg-white border border-[#D3E1F0] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-extrabold text-[#0B1324]">{auditInfo?.judul}</h3>
                {auditInfo?.hash && (
                  <span className="text-[10px] font-mono font-extrabold bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/40 px-2 py-0.5 rounded-md">
                    AUDIT #{auditInfo.hash}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#64748B] font-semibold">
                {formatWibTimestamp(auditInfo?.timestamp)} • {auditInfo?.totalPeserta} peserta
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopyAll}
                className="px-3 py-2 rounded-xl bg-[#F0F9FF] hover:bg-[#E0F2FE] text-[#0369A1] border border-[#BAE6FD] text-xs font-extrabold inline-flex items-center gap-1.5 transition-all cursor-pointer"
              >
                {copiedAll ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedAll ? 'Tersalin' : 'Salin Teks'}</span>
              </button>

              <button
                type="button"
                onClick={handleExportCsv}
                className="px-3 py-2 rounded-xl bg-[#F3F7FC] hover:bg-[#E8F0F8] text-[#0B1324] border border-[#B8CCE0] text-xs font-extrabold inline-flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#0369A1]" />
                <span>Ekspor CSV</span>
              </button>

              {isAdmin && (
                <button
                  type="button"
                  disabled={savingHistory}
                  onClick={handleSaveHistory}
                  className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold inline-flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                >
                  {savingHistory ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#38BDF8]" />
                  ) : (
                    <Save className="w-3.5 h-3.5 text-[#38BDF8]" />
                  )}
                  <span>Simpan Arsip</span>
                </button>
              )}
            </div>
          </div>

          {/* Grid Kartu Kelompok */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {groups.map((grp) => (
              <div
                key={grp.nomor}
                className="rounded-2xl overflow-hidden bg-white border border-[#D3E1F0] shadow-2xs flex flex-col"
              >
                <div className="bg-gradient-to-r from-[#0A1326] to-[#111E38] px-4 py-3 border-b border-[#38BDF8]/30 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-lg bg-[#38BDF8]/15 border border-[#38BDF8]/40 text-[#7DD3FC] text-xs font-extrabold inline-flex items-center justify-center tabular-nums">
                      {grp.nomor}
                    </span>
                    <span className="text-xs font-extrabold text-white tracking-wide">
                      Kelompok {grp.nomor}
                    </span>
                  </div>
                  <span className="text-[11px] font-bold text-[#7DD3FC] tabular-nums">
                    {grp.anggota.length} org
                  </span>
                </div>

                <ul className="divide-y divide-[#F1F5F9] p-2.5 flex-1">
                  {grp.anggota.map((m, idx) => (
                    <li
                      key={`${grp.nomor}-${m.id || idx}`}
                      className="px-2 py-2 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-extrabold text-[#0B1324] truncate">
                          {idx + 1}. {m.nama}
                        </p>
                        {m.nim && (
                          <p className="text-[10.5px] font-mono text-[#64748B] pl-3.5">
                            {m.nim}
                          </p>
                        )}
                      </div>

                      {m.isLeader && (
                        <span className="text-[10px] font-extrabold text-[#0369A1] bg-[#F0F9FF] border border-[#BAE6FD] px-2 py-0.5 rounded-full shrink-0">
                          Ketua
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Riwayat Pembagian Tersimpan */}
      {historyList.length > 0 && (
        <div className="rounded-2xl p-5 bg-white border border-[#D3E1F0] space-y-3">
          <div className="flex items-center gap-2 text-xs font-extrabold text-[#0B1324]">
            <History className="w-4 h-4 text-[#0EA5E9]" />
            <span>Arsip Kelompok</span>
          </div>

          <div className="divide-y divide-[#E8F0F8]">
            {historyList.map((item) => (
              <div
                key={item.id}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-extrabold text-[#0B1324] truncate">
                      {item.judul || 'Pembagian Kelompok'}
                    </span>
                    {item.audit_hash && (
                      <span className="text-[10px] font-mono font-bold text-[#0369A1] bg-[#F0F9FF] border border-[#BAE6FD] px-1.5 py-0.5 rounded">
                        #{item.audit_hash}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#64748B] tabular-nums">
                    {item.jumlah_kelompok} kelompok • {item.total_peserta} peserta •{' '}
                    {formatWibTimestamp(item.created_at)}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleLoadHistoryItem(item)}
                    className="px-3 py-1.5 rounded-xl bg-[#F3F7FC] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] text-xs font-extrabold inline-flex items-center gap-1.5 transition-all cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>Buka</span>
                  </button>

                  {isAdmin && (
                    <button
                      type="button"
                      disabled={deletingHistoryId === item.id}
                      onClick={() => handleRequestDeleteHistory(item)}
                      aria-label={`Hapus arsip ${item.judul || 'kelompok'}`}
                      className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition-all cursor-pointer disabled:opacity-50"
                    >
                      {deletingHistoryId === item.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}