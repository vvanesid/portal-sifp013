import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  copyToClipboard,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  escapeIcsText,
  normalizeEmail,
  onPortalEvent,
  readStorageJson,
  sanitizeHttpUrl,
  sanitizePlainText,
  writeStorageJson,
} from '../utils/portalUtils';
import {
  AlertTriangle,
  BookOpen,
  CalendarPlus,
  Check,
  CheckCircle2,
  Circle,
  ClipboardList,
  Clock,
  Copy,
  ExternalLink,
  Layers,
  RefreshCw,
  Search,
  User,
  Users,
  X,
} from 'lucide-react';

const TUGAS_EVENT_NAME = PORTAL_EVENTS.TUGAS_UPDATED;
const AKADEMIK_EVENT_NAME = PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated';
const TUGAS_SELECT_COLUMNS =
  'id, semester, matkul, judul, deskripsi, deadline, link_kumpul, created_at, kategori, label, tanggal_mulai, jenis_kumpul';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_KATEGORI = new Set([
  'Mentari',
  'MENTARI',
  'Mandiri',
  'Individu',
  'Kelompok',
  'Quiz',
  'Forum',
  'Praktikum',
  'UTS',
  'UAS',
]);

function getScopedStorageKeys(userEmail) {
  const cleanEmail = normalizeEmail(userEmail);
  const scope = cleanEmail || 'guest';
  return {
    cacheKey: `sifp013_tugas_cache_v3_${scope}`,
    doneMapKey: `sifp013_tugas_done_v3_${scope}`,
    legacyDoneIdsKey: cleanEmail ? `tugas_done_${cleanEmail}` : 'tugas_done_guest',
  };
}

function parseValidDate(rawDate) {
  if (!rawDate) return null;
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function extractPertemuan(row) {
  const directNum = Number(row?.pertemuan);
  if (Number.isInteger(directNum) && directNum >= 1 && directNum <= 21) {
    return directNum;
  }
  const textHint = `${row?.judul || ''} ${row?.label || ''}`;
  const match = textHint.match(/\b(?:pertemuan|p)\s*(\d{1,2})\b/i);
  if (match) {
    const num = Number(match[1]);
    if (Number.isInteger(num) && num >= 1 && num <= 21) return num;
  }
  return null;
}

function normalizeTugasRow(row, fallbackSemester = null) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const rawId = row.id ?? row.tugas_id;
  if (rawId === null || rawId === undefined) return null;

  const id = String(rawId).trim();
  if (!id || FORBIDDEN_KEYS.has(id)) return null;

  const semesterNum = Number(row.semester ?? fallbackSemester);
  const rawKategori = sanitizePlainText(
    row.kategori || row.jenis || row.tipe || 'Mentari',
    { maxLen: 24 }
  );
  const kategori = VALID_KATEGORI.has(rawKategori) ? rawKategori : 'Individu';
  const label = sanitizePlainText(row.label || 'Digital/Online', { maxLen: 40 });
  const jenisKumpul = sanitizePlainText(row.jenis_kumpul || 'mentari', {
    maxLen: 32,
  }).toLowerCase();

  const deadlineDate = parseValidDate(row.deadline || row.tenggat);
  const mulaiDate = parseValidDate(row.tanggal_mulai);
  const rawLink =
    row.link_kumpul ||
    row.link_pengumpulan ||
    row.link ||
    row.url ||
    row.tautan ||
    (kategori.toUpperCase() === 'MENTARI' || jenisKumpul === 'mentari'
      ? 'https://mentari.unpam.ac.id/'
      : '');

  return {
    id,
    matkul: sanitizePlainText(row.matkul || row.mata_kuliah || 'Mata Kuliah', { maxLen: 140 }),
    judul: sanitizePlainText(row.judul || row.nama_tugas || 'Tugas Perkuliahan', { maxLen: 180 }),
    deskripsi: sanitizePlainText(row.deskripsi || row.keterangan || '', { maxLen: 500 }),
    pertemuan: extractPertemuan(row),
    semester:
      Number.isInteger(semesterNum) && semesterNum >= 1 && semesterNum <= 14 ? semesterNum : null,
    kategori,
    label,
    jenis_kumpul: jenisKumpul,
    tanggal_mulai: mulaiDate ? mulaiDate.toISOString() : '',
    deadline: deadlineDate ? deadlineDate.toISOString() : '',
    link_pengumpulan: sanitizeHttpUrl(rawLink) || '',
  };
}

function mergeNormalizedTugasLists(lists, fallbackSemester = null) {
  const seenSignatures = new Set();
  const seenIds = new Set();
  const merged = [];

  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const rawRow of list) {
      const normalized = normalizeTugasRow(rawRow, fallbackSemester);
      if (!normalized) continue;
      if (seenIds.has(normalized.id)) continue;

      const sig = `${normalized.matkul.toLowerCase()}::${normalized.judul.toLowerCase()}::${
        normalized.deadline
      }`;
      if (seenSignatures.has(sig)) continue;

      seenIds.add(normalized.id);
      seenSignatures.add(sig);
      merged.push(normalized);
    }
  }

  merged.sort((a, b) => {
    const aTime = a.deadline ? parseValidDate(a.deadline)?.getTime() : Number.POSITIVE_INFINITY;
    const bTime = b.deadline ? parseValidDate(b.deadline)?.getTime() : Number.POSITIVE_INFINITY;
    if (aTime !== bTime) return aTime - bTime;
    return a.judul.localeCompare(b.judul, 'id');
  });

  return merged;
}

function normalizeDoneMap(raw) {
  const clean = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;

  Object.keys(raw).forEach((key) => {
    if (!key || FORBIDDEN_KEYS.has(key)) return;
    const entry = raw[key];
    if (typeof entry === 'boolean') {
      if (entry) {
        clean[key] = { done: true, updatedAt: new Date(0).toISOString() };
      }
      return;
    }
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const parsedTime = parseValidDate(entry.updatedAt);
      clean[key] = {
        done: Boolean(entry.done),
        updatedAt: parsedTime ? parsedTime.toISOString() : new Date(0).toISOString(),
      };
    }
  });

  return clean;
}

function getLatestUpdatedTs(doneMap) {
  let latest = 0;
  Object.keys(doneMap).forEach((key) => {
    const ts = parseValidDate(doneMap[key]?.updatedAt)?.getTime() || 0;
    if (ts > latest) latest = ts;
  });
  return latest;
}

function areIdListsEqual(listA, listB) {
  if (listA.length !== listB.length) return false;
  const sortedA = [...listA].sort();
  const sortedB = [...listB].sort();
  for (let i = 0; i < sortedA.length; i += 1) {
    if (sortedA[i] !== sortedB[i]) return false;
  }
  return true;
}

function readTugasCache(cacheKey) {
  const raw = readStorageJson(cacheKey, []);
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => normalizeTugasRow(item)).filter(Boolean);
}

function writeTugasCache(cacheKey, list) {
  const clean = (Array.isArray(list) ? list : [])
    .map((item) => normalizeTugasRow(item))
    .filter(Boolean);
  writeStorageJson(cacheKey, clean);
}

function readScopedDoneMap(doneMapKey, legacyDoneIdsKey) {
  const rawMap = readStorageJson(doneMapKey, null);
  const normalized = normalizeDoneMap(rawMap);

  const rawLegacyIds = readStorageJson(legacyDoneIdsKey, null);
  if (Array.isArray(rawLegacyIds)) {
    const legacySet = new Set(
      rawLegacyIds
        .map((id) => String(id ?? '').trim())
        .filter((id) => id && !FORBIDDEN_KEYS.has(id))
    );

    legacySet.forEach((id) => {
      if (!normalized[id]) {
        normalized[id] = { done: true, updatedAt: new Date().toISOString() };
      }
    });

    if (rawMap && typeof rawMap === 'object' && Object.keys(rawMap).length > 0) {
      Object.keys(normalized).forEach((id) => {
        if (!legacySet.has(id) && normalized[id]?.done) {
          normalized[id] = { done: false, updatedAt: new Date().toISOString() };
        }
      });
    }
  }

  return normalized;
}

function writeScopedDoneMap(doneMapKey, legacyDoneIdsKey, doneMap) {
  const normalized = normalizeDoneMap(doneMap);
  const plainObj = {};
  const doneIdsList = [];

  Object.keys(normalized).forEach((k) => {
    if (!FORBIDDEN_KEYS.has(k)) {
      plainObj[k] = normalized[k];
      if (normalized[k]?.done) {
        doneIdsList.push(k);
      }
    }
  });

  writeStorageJson(doneMapKey, plainObj);
  writeStorageJson(legacyDoneIdsKey, doneIdsList);
  return doneIdsList;
}

function getDeadlineInfo(deadlineIso, nowTs, isDone) {
  if (!deadlineIso) {
    return {
      label: 'Tanpa tenggat',
      formatted: '-',
      urgency: 'none',
      diffMs: Number.POSITIVE_INFINITY,
    };
  }

  const target = parseValidDate(deadlineIso);
  if (!target) {
    return {
      label: 'Tanpa tenggat',
      formatted: '-',
      urgency: 'none',
      diffMs: Number.POSITIVE_INFINITY,
    };
  }

  const formatted = new Intl.DateTimeFormat('id-ID', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  }).format(target);

  if (isDone) {
    return {
      label: 'Selesai',
      formatted,
      urgency: 'done',
      diffMs: target.getTime() - nowTs,
    };
  }

  const diffMs = target.getTime() - nowTs;
  const totalMinutes = Math.floor(diffMs / 60000);
  const totalHours = Math.floor(diffMs / 3600000);
  const totalDays = Math.ceil(diffMs / 86400000);

  if (diffMs < 0) {
    return {
      label: 'Terlewat',
      formatted,
      urgency: 'overdue',
      diffMs,
    };
  }

  if (totalHours < 24) {
    const label =
      totalHours >= 1 ? `${totalHours} jam lagi` : `${Math.max(1, totalMinutes)} mnt lagi`;
    return {
      label,
      formatted,
      urgency: 'urgent',
      diffMs,
    };
  }

  if (totalDays <= 2) {
    return {
      label: `H-${totalDays}`,
      formatted,
      urgency: 'soon',
      diffMs,
    };
  }

  return {
    label: `H-${totalDays}`,
    formatted,
    urgency: 'normal',
    diffMs,
  };
}

function formatIcsUtc(dateObj) {
  return dateObj.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
}

export default function Tugas({
  user: propUser,
  userId: propUserId,
  userEmail: propEmail,
  showAlert,
}) {
  const portalCtx = usePortalData();
  const rawUserId = propUserId || propUser?.id || null;
  const activeUserId =
    rawUserId && UUID_PATTERN.test(String(rawUserId).trim())
      ? String(rawUserId).trim()
      : null;
  const activeUserEmail = normalizeEmail(
    propEmail || propUser?.email || portalCtx?.userEmail || ''
  );
  const aktifSmt = Number(portalCtx?.aktifSmt) || null;

  const { cacheKey, doneMapKey, legacyDoneIdsKey } = useMemo(
    () => getScopedStorageKeys(activeUserEmail),
    [activeUserEmail]
  );

  const [tugasList, setTugasList] = useState(() => readTugasCache(cacheKey));
  const [doneMap, setDoneMap] = useState(() =>
    readScopedDoneMap(doneMapKey, legacyDoneIdsKey)
  );
  const [loading, setLoading] = useState(
    () => readTugasCache(cacheKey).length === 0 && isSupabaseConfigured
  );
  const [refreshing, setRefreshing] = useState(false);

  const [statusFilter, setStatusFilter] = useState('ALL');
  const [matkulFilter, setMatkulFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [copied, setCopied] = useState(false);
  const [nowTimestamp, setNowTimestamp] = useState(() => Date.now());

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const lastFetchRef = useRef(0);
  const copyTimerRef = useRef(null);
  const pendingSyncIdsRef = useRef(new Set());
  const latestDoneMapRef = useRef(doneMap);
  latestDoneMapRef.current = doneMap;
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Re-scope state lokal saat akun berganti atau logout (kepatuhan isolasi data UU PDP)
  useEffect(() => {
    const cachedList = readTugasCache(cacheKey);
    const scopedDone = readScopedDoneMap(doneMapKey, legacyDoneIdsKey);
    setTugasList(cachedList);
    setDoneMap(scopedDone);
    latestDoneMapRef.current = scopedDone;
    setLoading(cachedList.length === 0 && isSupabaseConfigured);
  }, [cacheKey, doneMapKey, legacyDoneIdsKey]);

  // Pembaruan timer hitung mundur setiap 1 menit saat tab aktif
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

  // Sinkronisasi dua arah status selesai (cloud <-> local) khusus public.tugas_mahasiswa
  const syncDoneWithCloud = useCallback(
    async (userId) => {
      if (!userId || !isSupabaseConfigured) return;

      try {
        const { data: sessionRes } = await supabase.auth.getSession();
        const sessionUid = sessionRes?.session?.user?.id;
        if (!sessionUid || sessionUid !== userId) return;

        const { data: cloudRow, error } = await supabase
          .from('tugas_mahasiswa')
          .select('done_ids, updated_at')
          .eq('user_id', userId)
          .maybeSingle();

        if (!isMountedRef.current || error) return;

        const localMap = readScopedDoneMap(doneMapKey, legacyDoneIdsKey);
        const mergedMap = normalizeDoneMap(localMap);
        const localLatestTs = getLatestUpdatedTs(mergedMap);

        const cloudIds = Array.isArray(cloudRow?.done_ids)
          ? Array.from(
              new Set(
                cloudRow.done_ids
                  .map((rawId) => String(rawId ?? '').trim())
                  .filter((id) => id && !FORBIDDEN_KEYS.has(id))
              )
            )
          : [];
        const cloudSet = new Set(cloudIds);
        const cloudTime = parseValidDate(cloudRow?.updated_at)?.getTime() || 0;
        const cloudIso = new Date(cloudTime || Date.now()).toISOString();

        if (cloudRow) {
          if (cloudTime > localLatestTs) {
            // Cloud lebih baru: terapkan centang maupun pembatalan centang dari perangkat lain
            cloudSet.forEach((tid) => {
              mergedMap[tid] = { done: true, updatedAt: cloudIso };
            });
            Object.keys(mergedMap).forEach((tid) => {
              const entryTs = parseValidDate(mergedMap[tid]?.updatedAt)?.getTime() || 0;
              if (!cloudSet.has(tid) && mergedMap[tid]?.done && entryTs <= cloudTime) {
                mergedMap[tid] = { done: false, updatedAt: cloudIso };
              }
            });
          } else {
            // Lokal lebih baru atau setara: tambahkan item cloud yang belum dikenal secara lokal
            cloudSet.forEach((tid) => {
              if (!mergedMap[tid]) {
                mergedMap[tid] = { done: true, updatedAt: cloudIso };
              }
            });
          }
        }

        const doneIdsList = writeScopedDoneMap(doneMapKey, legacyDoneIdsKey, mergedMap);
        if (isMountedRef.current) {
          setDoneMap(mergedMap);
          latestDoneMapRef.current = mergedMap;
        }

        const needsUpsert =
          (!cloudRow && doneIdsList.length > 0) ||
          (Boolean(cloudRow) && !areIdListsEqual(doneIdsList, cloudIds));

        if (needsUpsert) {
          await supabase.from('tugas_mahasiswa').upsert(
            {
              user_id: userId,
              user_email: activeUserEmail || null,
              done_ids: doneIdsList,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'user_id' }
          );
        }
      } catch {
        // Pertahankan checklist lokal bila koneksi ke server gagal
      }
    },
    [doneMapKey, legacyDoneIdsKey, activeUserEmail]
  );

  const fetchTugas = useCallback(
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
        const kuliahRes = await supabase
          .from('tugas_kuliah')
          .select(TUGAS_SELECT_COLUMNS)
          .order('deadline', { ascending: true, nullsFirst: false });

        if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

        if (!kuliahRes.error && Array.isArray(kuliahRes.data)) {
          const merged = mergeNormalizedTugasLists([kuliahRes.data], aktifSmt);
          setTugasList(merged);
          writeTugasCache(cacheKey, merged);
        }

        if (activeUserId) {
          await syncDoneWithCloud(activeUserId);
        }
      } catch {
        // Pertahankan cache terakhir saat offline
      } finally {
        if (isMountedRef.current && seq === fetchSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [activeUserId, syncDoneWithCloud, aktifSmt, cacheKey]
  );

  useEffect(() => {
    fetchTugas(false);

    const debouncedFetch = createDebouncedFn(() => {
      fetchTugas(false);
    }, 300);

    const debouncedLocalSync = createDebouncedFn(() => {
      const synced = readScopedDoneMap(doneMapKey, legacyDoneIdsKey);
      if (isMountedRef.current) {
        setDoneMap(synced);
        latestDoneMapRef.current = synced;
      }
    }, 150);

    const handleTugasBusEvent = (detail) => {
      if (detail && typeof detail === 'object' && detail.tugasId) {
        debouncedLocalSync();
      } else {
        debouncedFetch();
      }
    };

    const setupChannel = () => {
      if (!isSupabaseConfigured) return null;
      let ch = supabase
        .channel(`public-tugas-${Date.now()}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'tugas_kuliah' },
          debouncedFetch
        );

      if (activeUserId) {
        ch = ch.on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'tugas_mahasiswa',
            filter: `user_id=eq.${activeUserId}`,
          },
          () => syncDoneWithCloud(activeUserId)
        );
      }

      return ch.subscribe();
    };

    let channel = setupChannel();
    const unsubPortalTugas = onPortalEvent(TUGAS_EVENT_NAME, handleTugasBusEvent);
    const unsubAkademik = onPortalEvent(AKADEMIK_EVENT_NAME, debouncedFetch);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 15000) {
        fetchTugas(false);
        if (channel) {
          supabase.removeChannel(channel);
          channel = setupChannel();
        }
      }
    };

    const handleStorageSync = (e) => {
      if (e.key === cacheKey) {
        setTugasList(readTugasCache(cacheKey));
      } else if (e.key === doneMapKey || e.key === legacyDoneIdsKey) {
        debouncedLocalSync();
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('tugas-status-changed', debouncedLocalSync);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      debouncedFetch.cancel();
      debouncedLocalSync.cancel();
      unsubPortalTugas();
      unsubAkademik();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('tugas-status-changed', debouncedLocalSync);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [fetchTugas, activeUserId, syncDoneWithCloud, cacheKey, doneMapKey, legacyDoneIdsKey]);

  const handleToggleDone = useCallback(
    async (tugasId) => {
      if (!tugasId || FORBIDDEN_KEYS.has(tugasId)) return;
      if (pendingSyncIdsRef.current.has(tugasId)) return;

      const currentMap = latestDoneMapRef.current;
      const nowIso = new Date().toISOString();
      const prevDone = Boolean(currentMap[tugasId]?.done);
      const nextDone = !prevDone;

      const nextMap = normalizeDoneMap(currentMap);
      nextMap[tugasId] = { done: nextDone, updatedAt: nowIso };

      setDoneMap(nextMap);
      latestDoneMapRef.current = nextMap;
      const doneIdsList = writeScopedDoneMap(doneMapKey, legacyDoneIdsKey, nextMap);

      window.dispatchEvent(new Event('tugas-status-changed'));
      emitPortalEvent(TUGAS_EVENT_NAME, { tugasId, done: nextDone });

      if (!activeUserId || !isSupabaseConfigured) return;

      pendingSyncIdsRef.current.add(tugasId);
      try {
        const { data: sessionRes } = await supabase.auth.getSession();
        const sessionUid = sessionRes?.session?.user?.id;
        if (!sessionUid || sessionUid !== activeUserId) return;

        await supabase.from('tugas_mahasiswa').upsert(
          {
            user_id: activeUserId,
            user_email: activeUserEmail || null,
            done_ids: doneIdsList,
            updated_at: nowIso,
          },
          { onConflict: 'user_id' }
        );
      } catch {
        // Status tetap tersimpan lokal dan akan tersinkronisasi saat online kembali
      } finally {
        pendingSyncIdsRef.current.delete(tugasId);
      }
    },
    [activeUserId, activeUserEmail, doneMapKey, legacyDoneIdsKey]
  );

  const activeSemesterTasks = useMemo(() => {
    if (!aktifSmt) return tugasList;
    const hasSemester = tugasList.some((t) => t.semester !== null);
    if (!hasSemester) return tugasList;
    const filtered = tugasList.filter(
      (t) => t.semester === null || Number(t.semester) === aktifSmt
    );
    return filtered.length > 0 ? filtered : tugasList;
  }, [tugasList, aktifSmt]);

  const matkulOptions = useMemo(() => {
    const set = new Set();
    activeSemesterTasks.forEach((t) => {
      if (t.matkul) set.add(t.matkul);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [activeSemesterTasks]);

  const stats = useMemo(() => {
    let doneCount = 0;
    let urgentCount = 0;

    activeSemesterTasks.forEach((t) => {
      const isDone = Boolean(doneMap[t.id]?.done);
      if (isDone) {
        doneCount += 1;
        return;
      }
      const info = getDeadlineInfo(t.deadline, nowTimestamp, false);
      if (info.urgency === 'overdue' || info.urgency === 'urgent' || info.urgency === 'soon') {
        urgentCount += 1;
      }
    });

    const total = activeSemesterTasks.length;
    return {
      total,
      pending: Math.max(0, total - doneCount),
      urgent: urgentCount,
      done: doneCount,
    };
  }, [activeSemesterTasks, doneMap, nowTimestamp]);

  const filteredTasks = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();

    return activeSemesterTasks
      .filter((t) => {
        const isDone = Boolean(doneMap[t.id]?.done);
        const info = getDeadlineInfo(t.deadline, nowTimestamp, isDone);

        if (statusFilter === 'PENDING' && isDone) return false;
        if (statusFilter === 'DONE' && !isDone) return false;
        if (
          statusFilter === 'URGENT' &&
          (isDone || !['overdue', 'urgent', 'soon'].includes(info.urgency))
        ) {
          return false;
        }

        if (matkulFilter !== 'ALL' && t.matkul !== matkulFilter) return false;

        if (q) {
          const hay = `${t.judul} ${t.matkul} ${t.deskripsi} ${t.label} ${t.kategori} ${
            t.pertemuan ? `pertemuan ${t.pertemuan} p${t.pertemuan}` : ''
          }`.toLowerCase();
          if (!hay.includes(q)) return false;
        }

        return true;
      })
      .sort((a, b) => {
        const aDone = Boolean(doneMap[a.id]?.done);
        const bDone = Boolean(doneMap[b.id]?.done);
        if (aDone !== bDone) return aDone ? 1 : -1;

        const aTime = a.deadline ? parseValidDate(a.deadline)?.getTime() : Number.POSITIVE_INFINITY;
        const bTime = b.deadline ? parseValidDate(b.deadline)?.getTime() : Number.POSITIVE_INFINITY;
        if (aTime !== bTime) return aTime - bTime;

        return a.judul.localeCompare(b.judul, 'id');
      });
  }, [activeSemesterTasks, doneMap, statusFilter, matkulFilter, deferredSearchQuery, nowTimestamp]);

  const handleCopyWhatsApp = useCallback(async () => {
    const pendingItems = filteredTasks.filter((t) => !doneMap[t.id]?.done);
    const sourceItems = pendingItems.length > 0 ? pendingItems : filteredTasks;
    if (sourceItems.length === 0) return;

    const lines = ['*DAFTAR TUGAS KULIAH SIFP013*\n'];
    sourceItems.forEach((t, idx) => {
      const info = getDeadlineInfo(t.deadline, nowTimestamp, Boolean(doneMap[t.id]?.done));
      const pTag = t.pertemuan ? ` [P${t.pertemuan}]` : '';
      lines.push(`${idx + 1}. *${t.judul}*${pTag}`);
      lines.push(`   Matkul: ${t.matkul}`);
      lines.push(`   Tenggat: ${info.formatted} (${info.label})`);
      if (t.link_pengumpulan) lines.push(`   Link: ${t.link_pengumpulan}`);
      lines.push('');
    });

    const ok = await copyToClipboard(lines.join('\n').trim());
    if (!ok) {
      showAlert?.('Gagal menyalin daftar tugas.', 'error');
      return;
    }

    setCopied(true);
    showAlert?.('Daftar tugas tersalin.', 'sukses');
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopied(false);
    }, 2200);
  }, [filteredTasks, doneMap, nowTimestamp, showAlert]);

  const handleExportIcs = useCallback(() => {
    const exportable = filteredTasks.filter(
      (t) => !doneMap[t.id]?.done && Boolean(parseValidDate(t.deadline))
    );
    if (exportable.length === 0) {
      showAlert?.('Belum ada tugas aktif bertenggat.', 'info');
      return;
    }

    const dtStamp = formatIcsUtc(new Date());
    const events = exportable.map((t) => {
      const endDate = parseValidDate(t.deadline);
      const startDate = new Date(endDate.getTime() - 3600000);
      const descParts = [`Mata Kuliah: ${t.matkul}`, `Kategori: ${t.kategori}`];
      if (t.label) descParts.push(`Label: ${t.label}`);
      if (t.pertemuan) descParts.push(`Pertemuan: ${t.pertemuan}`);
      if (t.deskripsi) descParts.push(`Catatan: ${t.deskripsi}`);
      if (t.link_pengumpulan) descParts.push(`Link: ${t.link_pengumpulan}`);

      return [
        'BEGIN:VEVENT',
        `UID:sifp013-tugas-${t.id}@portal.unpam`,
        `DTSTAMP:${dtStamp}`,
        `DTSTART:${formatIcsUtc(startDate)}`,
        `DTEND:${formatIcsUtc(endDate)}`,
        `SUMMARY:${escapeIcsText(`[Tugas] ${t.judul} - ${t.matkul}`)}`,
        `DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`,
        'BEGIN:VALARM',
        'TRIGGER:-PT2H',
        'ACTION:DISPLAY',
        `DESCRIPTION:${escapeIcsText(`Tenggat tugas ${t.judul} 2 jam lagi`)}`,
        'END:VALARM',
        'END:VEVENT',
      ].join('\r\n');
    });

    const icsContent = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Portal SIFP013 UNPAM//Daftar Tugas//ID',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      ...events,
      'END:VCALENDAR',
    ].join('\r\n');

    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Tenggat-Tugas-SIFP013.ics';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showAlert?.('File kalender .ics diunduh.', 'sukses');
  }, [filteredTasks, doneMap, showAlert]);

  return (
    <div className="card-elevated rounded-2xl p-6 animate-fade-in space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-[#EFECE6] text-[#181C24] border border-[#E2DFD7] shrink-0">
            <ClipboardList className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-xl font-extrabold text-[#181C24]">Daftar Tugas</h2>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {filteredTasks.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleExportIcs}
                className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-[#EFECE6] hover:bg-[#181C24] text-[#181C24] hover:text-white border border-[#E2DFD7] transition inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CalendarPlus className="w-3.5 h-3.5" />
                <span>Simpan .ics</span>
              </button>

              <button
                type="button"
                onClick={handleCopyWhatsApp}
                className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-[#2B313E] hover:bg-[#181C24] text-white transition inline-flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-[#E8C584]" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-[#E8C584]" />
                )}
                <span>{copied ? 'Tersalin!' : 'Salin WA'}</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => fetchTugas(true)}
            disabled={refreshing}
            aria-label="Muat ulang daftar tugas"
            className="p-2 rounded-full bg-[#EFECE6] hover:bg-[#E2DFD7] text-[#181C24] border border-[#E2DFD7] transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Ringkasan Statistik */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <button
          type="button"
          aria-pressed={statusFilter === 'ALL'}
          onClick={() => setStatusFilter('ALL')}
          className={`p-3 rounded-xl border text-left transition cursor-pointer ${
            statusFilter === 'ALL'
              ? 'bg-[#181C24] text-white border-[#181C24]'
              : 'bg-[#EFECE6]/70 text-[#181C24] border-[#E2DFD7] hover:bg-[#EFECE6]'
          }`}
        >
          <span className="text-[11px] font-semibold opacity-75 block">Total</span>
          <span className="text-lg font-extrabold tabular-nums">{stats.total}</span>
        </button>

        <button
          type="button"
          aria-pressed={statusFilter === 'PENDING'}
          onClick={() => setStatusFilter('PENDING')}
          className={`p-3 rounded-xl border text-left transition cursor-pointer ${
            statusFilter === 'PENDING'
              ? 'bg-[#181C24] text-white border-[#181C24]'
              : 'bg-[#FDF8EE] text-[#8A5E1B] border-[#E8D4AE] hover:bg-[#FDF8EE]/80'
          }`}
        >
          <span className="text-[11px] font-semibold opacity-80 block">Belum Selesai</span>
          <span className="text-lg font-extrabold tabular-nums">{stats.pending}</span>
        </button>

        <button
          type="button"
          aria-pressed={statusFilter === 'URGENT'}
          onClick={() => setStatusFilter('URGENT')}
          className={`p-3 rounded-xl border text-left transition cursor-pointer ${
            statusFilter === 'URGENT'
              ? 'bg-red-700 text-white border-red-700'
              : 'bg-red-50/70 text-red-800 border-red-200 hover:bg-red-50'
          }`}
        >
          <span className="text-[11px] font-semibold opacity-80 block">Mendesak</span>
          <span className="text-lg font-extrabold tabular-nums">{stats.urgent}</span>
        </button>

        <button
          type="button"
          aria-pressed={statusFilter === 'DONE'}
          onClick={() => setStatusFilter('DONE')}
          className={`p-3 rounded-xl border text-left transition cursor-pointer ${
            statusFilter === 'DONE'
              ? 'bg-emerald-800 text-white border-emerald-800'
              : 'bg-emerald-50/70 text-emerald-800 border-emerald-200 hover:bg-emerald-50'
          }`}
        >
          <span className="text-[11px] font-semibold opacity-80 block">Selesai</span>
          <span className="text-lg font-extrabold tabular-nums">{stats.done}</span>
        </button>
      </div>

      {/* Pencarian & Filter Mata Kuliah */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[#767C89] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            maxLength={100}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari tugas, matkul, P1–P21..."
            aria-label="Cari tugas kuliah"
            className="w-full pl-10 pr-8 py-2.5 bg-[#EFECE6]/60 focus:bg-white border border-[#E2DFD7] rounded-xl text-xs sm:text-sm text-[#181C24] focus:outline-none focus:ring-2 focus:ring-[#C28B34]/35 focus:border-[#C28B34] transition"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Hapus pencarian"
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[#767C89] hover:text-[#181C24] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {matkulOptions.length > 0 && (
          <select
            aria-label="Filter mata kuliah"
            value={matkulFilter}
            onChange={(e) => setMatkulFilter(e.target.value)}
            className="px-3.5 py-2.5 bg-[#EFECE6]/60 border border-[#E2DFD7] rounded-xl text-xs font-bold text-[#181C24] focus:outline-none focus:border-[#C28B34] sm:max-w-[230px] cursor-pointer"
          >
            <option value="ALL">Semua Matkul</option>
            {matkulOptions.map((mk) => (
              <option key={mk} value={mk}>
                {mk}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Daftar Kartu Tugas */}
      {loading ? (
        <div className="space-y-3 animate-pulse" aria-hidden="true">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-24 rounded-2xl bg-[#EFECE6]/70 border border-[#E2DFD7]" />
          ))}
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="p-8 bg-[#EFECE6]/70 border-2 border-dashed border-[#CFCBC0] rounded-xl text-center">
          <ClipboardList className="w-9 h-9 text-[#767C89] mx-auto mb-2" />
          <h4 className="font-extrabold text-[#181C24] text-sm">Belum ada tugas.</h4>
          {(searchQuery || statusFilter !== 'ALL' || matkulFilter !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setStatusFilter('ALL');
                setMatkulFilter('ALL');
              }}
              className="mt-2.5 px-3.5 py-1.5 rounded-full bg-[#181C24] text-white text-xs font-bold cursor-pointer"
            >
              Reset Filter
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredTasks.map((item) => {
            const isDone = Boolean(doneMap[item.id]?.done);
            const deadlineInfo = getDeadlineInfo(item.deadline, nowTimestamp, isDone);

            const badgeStyle =
              deadlineInfo.urgency === 'done'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : deadlineInfo.urgency === 'overdue'
                ? 'bg-red-50 text-red-700 border-red-200'
                : deadlineInfo.urgency === 'urgent'
                ? 'bg-amber-50 text-amber-800 border-amber-300'
                : deadlineInfo.urgency === 'soon'
                ? 'bg-[#FDF8EE] text-[#8A5E1B] border-[#E8D4AE]'
                : 'bg-[#EFECE6] text-[#4A505C] border-[#E2DFD7]';

            return (
              <article
                key={item.id}
                className={`p-4 rounded-2xl border transition flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 ${
                  isDone
                    ? 'bg-[#EFECE6]/45 border-[#E2DFD7] opacity-80'
                    : deadlineInfo.urgency === 'overdue'
                    ? 'bg-red-50/35 border-red-200'
                    : 'bg-white border-[#E2DFD7] hover:border-[#C28B34]/70'
                }`}
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => handleToggleDone(item.id)}
                    aria-pressed={isDone}
                    aria-label={isDone ? 'Tandai belum selesai' : 'Tandai selesai'}
                    className="mt-0.5 text-[#181C24] hover:text-[#C28B34] transition shrink-0 cursor-pointer"
                  >
                    {isDone ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                    ) : (
                      <Circle className="w-5 h-5 text-[#767C89]" />
                    )}
                  </button>

                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#4A505C] bg-[#EFECE6] px-2.5 py-0.5 rounded-md">
                        <BookOpen className="w-3 h-3 text-[#C28B34]" />
                        <span>{item.matkul}</span>
                      </span>

                      {item.pertemuan && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#181C24] bg-[#FDF8EE] border border-[#E8D4AE] px-2 py-0.5 rounded-md">
                          <Layers className="w-3 h-3 text-[#C28B34]" />
                          <span>P{item.pertemuan}</span>
                        </span>
                      )}

                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#4A505C] bg-white border border-[#E2DFD7] px-2 py-0.5 rounded-md">
                        {item.kategori === 'Kelompok' ? (
                          <Users className="w-3 h-3 text-[#767C89]" />
                        ) : (
                          <User className="w-3 h-3 text-[#767C89]" />
                        )}
                        <span>{item.kategori}</span>
                      </span>

                      {item.label && item.label.toLowerCase() !== item.kategori.toLowerCase() && (
                        <span className="text-[10.5px] font-semibold text-[#4A505C] bg-[#EFECE6]/70 border border-[#E2DFD7] px-2 py-0.5 rounded-md">
                          {item.label}
                        </span>
                      )}
                    </div>

                    <h3
                      className={`font-extrabold text-sm sm:text-base leading-snug ${
                        isDone ? 'line-through text-[#767C89]' : 'text-[#181C24]'
                      }`}
                    >
                      {item.judul}
                    </h3>

                    {item.deskripsi && (
                      <p className="text-xs text-[#4A505C] leading-relaxed">{item.deskripsi}</p>
                    )}

                    {item.deadline && (
                      <div className="flex items-center gap-1.5 text-xs text-[#767C89]">
                        <Clock className="w-3.5 h-3.5 text-[#C28B34]" />
                        <span>Tenggat: {deadlineInfo.formatted} WIB</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 shrink-0 pl-8 sm:pl-0">
                  <span
                    className={`text-xs font-extrabold px-2.5 py-1.5 rounded-lg border inline-flex items-center gap-1 whitespace-nowrap ${badgeStyle}`}
                  >
                    {(deadlineInfo.urgency === 'overdue' || deadlineInfo.urgency === 'urgent') &&
                      !isDone && <AlertTriangle className="w-3 h-3" />}
                    <span>{deadlineInfo.label}</span>
                  </span>

                  {item.link_pengumpulan && (
                    <a
                      href={item.link_pengumpulan}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="px-3 py-1.5 rounded-lg bg-[#181C24] hover:bg-[#2B313E] text-white text-xs font-bold inline-flex items-center gap-1.5 transition whitespace-nowrap"
                    >
                      <span>Kumpul</span>
                      <ExternalLink className="w-3 h-3 text-[#E8C584]" />
                    </a>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}