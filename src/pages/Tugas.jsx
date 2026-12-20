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
  withTransientRetry,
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
const STRICT_MODE_JOIN_DELAY_MS = 60;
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
    document.addEventListener('visibilitychange', tick, { passive: true });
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

        const { data: cloudRow, error } = await withTransientRetry(() =>
          supabase
            .from('tugas_mahasiswa')
            .select('done_ids, updated_at')
            .eq('user_id', userId)
            .maybeSingle()
        );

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
        const kuliahRes = await withTransientRetry(() =>
          supabase
            .from('tugas_kuliah')
            .select(TUGAS_SELECT_COLUMNS)
            .order('deadline', { ascending: true, nullsFirst: false })
        );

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

    let cancelled = false;
    let publicChannel = null;
    let personalChannel = null;

    const setupChannels = () => {
      if (!isSupabaseConfigured || cancelled || !isMountedRef.current) return;
      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      publicChannel = supabase
        .channel(`public-tugas-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'tugas_kuliah' },
          debouncedFetch
        )
        .subscribe();

      // Isolasi tugas_mahasiswa di channel terpisah agar tidak memengaruhi channel publik
      if (activeUserId) {
        personalChannel = supabase
          .channel(`personal-tugas-${activeUserId}-${uid}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'tugas_mahasiswa',
              filter: `user_id=eq.${activeUserId}`,
            },
            () => syncDoneWithCloud(activeUserId)
          )
          .subscribe();
      }
    };

    const joinTimer = window.setTimeout(setupChannels, STRICT_MODE_JOIN_DELAY_MS);
    const unsubPortalTugas = onPortalEvent(TUGAS_EVENT_NAME, handleTugasBusEvent);
    const unsubAkademik = onPortalEvent(AKADEMIK_EVENT_NAME, debouncedFetch);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 15000) {
        fetchTugas(false);
        if (publicChannel) {
          supabase.removeChannel(publicChannel);
          publicChannel = null;
        }
        if (personalChannel) {
          supabase.removeChannel(personalChannel);
          personalChannel = null;
        }
        setupChannels();
      }
    };

    const handleStorageSync = (e) => {
      if (e.key === cacheKey) {
        setTugasList(readTugasCache(cacheKey));
      } else if (e.key === doneMapKey || e.key === legacyDoneIdsKey) {
        debouncedLocalSync();
      }
    };

    document.addEventListener('visibilitychange', handleResume, { passive: true });
    window.addEventListener('pageshow', handleResume, { passive: true });
    window.addEventListener('tugas-status-changed', debouncedLocalSync);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      debouncedLocalSync.cancel();
      unsubPortalTugas();
      unsubAkademik();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('tugas-status-changed', debouncedLocalSync);
      window.removeEventListener('storage', handleStorageSync);
      if (publicChannel) supabase.removeChannel(publicChannel);
      if (personalChannel) supabase.removeChannel(personalChannel);
    };
  }, [fetchTugas, activeUserId, syncDoneWithCloud, cacheKey, doneMapKey, legacyDoneIdsKey]);

  const commitDoneState = useCallback(
    async (tugasId, targetDone) => {
      if (!tugasId || FORBIDDEN_KEYS.has(tugasId)) return;

      const currentMap = latestDoneMapRef.current;
      const nowIso = new Date().toISOString();
      const nextMap = normalizeDoneMap(currentMap);
      nextMap[tugasId] = { done: targetDone, updatedAt: nowIso };

      setDoneMap(nextMap);
      latestDoneMapRef.current = nextMap;
      const doneIdsList = writeScopedDoneMap(doneMapKey, legacyDoneIdsKey, nextMap);

      window.dispatchEvent(new Event('tugas-status-changed'));
      emitPortalEvent(TUGAS_EVENT_NAME, { tugasId, done: targetDone });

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

  const handleToggleDone = useCallback(
    (tugasId) => {
      if (!tugasId || FORBIDDEN_KEYS.has(tugasId)) return;
      if (pendingSyncIdsRef.current.has(tugasId)) return;

      const prevDone = Boolean(latestDoneMapRef.current[tugasId]?.done);
      const nextDone = !prevDone;

      void commitDoneState(tugasId, nextDone);

      showAlert?.(nextDone ? 'Ditandai selesai.' : 'Ditandai belum selesai.', 'info', {
        duration: 4000,
        action: {
          label: 'Urungkan',
          onClick: () => {
            void commitDoneState(tugasId, prevDone);
          },
        },
      });
    },
    [commitDoneState, showAlert]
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
    const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
    return {
      total,
      pending: Math.max(0, total - doneCount),
      urgent: urgentCount,
      done: doneCount,
      pct,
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
      showAlert?.('Belum ada tugas aktif bertenggat.', 'warning');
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

  const topAccentLine =
    stats.urgent > 0
      ? 'from-[#E11D48] via-[#F59E0B] to-[#3B82F6]'
      : 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]';

  const hasActiveFilter = Boolean(searchQuery) || statusFilter !== 'ALL' || matkulFilter !== 'ALL';
  const allCompletedEmpty =
    !hasActiveFilter && stats.total > 0 && stats.pending === 0;

  return (
    <div className="surface-widget rounded-2xl overflow-hidden animate-fade-in">
      {/* Garis Aksen Atas Semantik */}
      <div aria-hidden="true" className={`h-[2.5px] w-full bg-gradient-to-r ${topAccentLine}`} />

      <div className="p-5 sm:p-6 space-y-5">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl badge-warning flex items-center justify-center shrink-0">
              <ClipboardList className="w-5 h-5" />
            </div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] tracking-tight">
                Tugas
              </h2>
              {aktifSmt && (
                <span className="badge-indigo text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full tabular-nums">
                  SMT {aktifSmt}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {filteredTasks.length > 0 && (
              <>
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
              onClick={() => fetchTugas(true)}
              disabled={refreshing}
              aria-label="Segarkan daftar tugas"
              title="Segarkan daftar tugas"
              className="w-9 h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 ${refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''}`}
              />
            </button>
          </div>
        </div>

        {/* Ringkasan Statistik Semantik 4-Kolom */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <button
            type="button"
            aria-pressed={statusFilter === 'ALL'}
            onClick={() => setStatusFilter('ALL')}
            className={`p-3.5 rounded-xl text-left transition-colors duration-150 active:scale-[0.98] cursor-pointer ${
              statusFilter === 'ALL'
                ? 'btn-primary tactile-btn justify-between flex-col items-start'
                : 'surface-sub hover:border-[var(--accent-royal-border)] text-[var(--text-primary)]'
            }`}
          >
            <span className="text-[11px] font-bold block">Total</span>
            <span className="text-lg font-extrabold tabular-nums">{stats.total}</span>
          </button>

          <button
            type="button"
            aria-pressed={statusFilter === 'PENDING'}
            onClick={() => setStatusFilter('PENDING')}
            className={`p-3.5 rounded-xl text-left transition-colors duration-150 active:scale-[0.98] cursor-pointer ${
              statusFilter === 'PENDING'
                ? 'btn-warning justify-between flex-col items-start'
                : 'badge-warning'
            }`}
          >
            <span className="text-[11px] font-bold block">Belum</span>
            <span className="text-lg font-extrabold tabular-nums">{stats.pending}</span>
          </button>

          <button
            type="button"
            aria-pressed={statusFilter === 'URGENT'}
            onClick={() => setStatusFilter('URGENT')}
            className={`p-3.5 rounded-xl text-left transition-colors duration-150 active:scale-[0.98] cursor-pointer ${
              statusFilter === 'URGENT'
                ? 'btn-danger justify-between flex-col items-start'
                : 'badge-danger'
            }`}
          >
            <span className="text-[11px] font-bold block">Mendesak</span>
            <span className="text-lg font-extrabold tabular-nums">{stats.urgent}</span>
          </button>

          <button
            type="button"
            aria-pressed={statusFilter === 'DONE'}
            onClick={() => setStatusFilter('DONE')}
            className={`p-3.5 rounded-xl text-left transition-colors duration-150 active:scale-[0.98] cursor-pointer ${
              statusFilter === 'DONE'
                ? 'btn-success justify-between flex-col items-start'
                : 'badge-success'
            }`}
          >
            <span className="text-[11px] font-bold block">Selesai</span>
            <span className="text-lg font-extrabold tabular-nums">{stats.done}</span>
          </button>
        </div>

        {/* Progress Bar Penyelesaian Semester */}
        {stats.total > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-[var(--text-muted)] tabular-nums">
              <span>Progres Selesai</span>
              <span className="text-[var(--text-primary)]">
                {stats.done}/{stats.total} ({stats.pct}%)
              </span>
            </div>
            <div
              role="progressbar"
              aria-valuenow={stats.pct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Progres penyelesaian tugas"
              className="w-full h-2 neu-track rounded-full"
            >
              <div
                className="h-2 rounded-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#10B981] transition-[width] duration-300"
                style={{ width: `${stats.pct}%` }}
              />
            </div>
          </div>
        )}

        {/* Pencarian & Filter Mata Kuliah */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              maxLength={100}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari tugas, matkul, P1–P21..."
              aria-label="Cari tugas kuliah"
              className="w-full pl-10 pr-9 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-xs sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Hapus pencarian"
                className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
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
              className="px-3.5 py-2.5 bg-[var(--surface-sub)] border border-[var(--border-strong)] rounded-xl text-xs font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] sm:max-w-[230px] cursor-pointer transition-colors duration-150"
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

        <span className="sr-only" aria-live="polite">
          {filteredTasks.length} tugas ditampilkan
        </span>

        {/* Daftar Kartu Tugas */}
        {loading ? (
          <div className="space-y-3" aria-hidden="true">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="surface-sub p-4 rounded-2xl flex items-center justify-between gap-3"
              >
                <div className="space-y-2.5 flex-1">
                  <div className="flex gap-2">
                    <div className="h-4 w-28 rounded-full skeleton-shimmer" />
                    <div className="h-4 w-14 rounded-full skeleton-shimmer" />
                  </div>
                  <div className="h-4 w-3/4 rounded skeleton-shimmer" />
                  <div className="h-3 w-44 rounded skeleton-shimmer" />
                </div>
                <div className="h-8 w-20 rounded-xl skeleton-shimmer shrink-0" />
              </div>
            ))}
          </div>
        ) : filteredTasks.length === 0 ? (
          <div className="surface-sub p-8 border-dashed border-[var(--border-strong)] rounded-2xl text-center space-y-3">
            {allCompletedEmpty ? (
              <div className="w-12 h-12 clay-icon badge-success flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-6 h-6" />
              </div>
            ) : (
              <div className="w-12 h-12 clay-icon badge-warning flex items-center justify-center mx-auto">
                <ClipboardList className="w-6 h-6" />
              </div>
            )}
            <h4 className="font-extrabold text-[var(--text-primary)] text-sm">
              {allCompletedEmpty ? 'Semua tugas selesai.' : 'Belum ada tugas.'}
            </h4>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setStatusFilter('ALL');
                  setMatkulFilter('ALL');
                }}
                className="btn-primary tactile-btn px-3.5 py-1.5 text-xs"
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
                  ? 'badge-success'
                  : deadlineInfo.urgency === 'overdue'
                  ? 'badge-danger'
                  : deadlineInfo.urgency === 'urgent' || deadlineInfo.urgency === 'soon'
                  ? 'badge-warning'
                  : 'badge-royal';

              return (
                <article
                  key={item.id}
                  className={`p-4 rounded-2xl border transition-colors duration-150 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 ${
                    isDone
                      ? 'bg-[var(--bg-muted)] border-[var(--border-widget)]'
                      : deadlineInfo.urgency === 'overdue'
                      ? 'bg-[var(--status-danger-bg)] border-[var(--status-danger-border)] border-l-[3px] border-l-[var(--status-danger-text)]'
                      : 'surface-sub hover:border-[var(--accent-royal-border)]'
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => handleToggleDone(item.id)}
                      aria-pressed={isDone}
                      aria-label={isDone ? 'Tandai belum selesai' : 'Tandai selesai'}
                      className="mt-0.5 hover:scale-110 active:scale-95 transition-transform shrink-0 cursor-pointer"
                    >
                      {isDone ? (
                        <CheckCircle2 className="w-5 h-5 text-[var(--status-success-text)]" />
                      ) : (
                        <Circle className="w-5 h-5 text-[var(--text-muted)] hover:text-[var(--accent-royal)] transition-colors duration-150" />
                      )}
                    </button>

                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="badge-info inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full">
                          <BookOpen className="w-3 h-3" />
                          <span>{item.matkul}</span>
                        </span>

                        {item.pertemuan && (
                          <span className="badge-indigo inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full tabular-nums">
                            <Layers className="w-3 h-3" />
                            <span>P{item.pertemuan}</span>
                          </span>
                        )}

                        <span className="badge-indigo inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full">
                          {item.kategori === 'Kelompok' ? (
                            <Users className="w-3 h-3" />
                          ) : (
                            <User className="w-3 h-3" />
                          )}
                          <span>{item.kategori}</span>
                        </span>

                        {item.label && item.label.toLowerCase() !== item.kategori.toLowerCase() && (
                          <span className="text-[10.5px] font-semibold text-[var(--text-muted)] bg-[var(--surface-1)] border border-[var(--border-widget)] px-2 py-0.5 rounded-full">
                            {item.label}
                          </span>
                        )}
                      </div>

                      <h3
                        className={`font-extrabold text-sm sm:text-base leading-snug ${
                          isDone
                            ? 'line-through text-[var(--text-muted)]'
                            : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {item.judul}
                      </h3>

                      {item.deskripsi && (
                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                          {item.deskripsi}
                        </p>
                      )}

                      {item.deadline && (
                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] tabular-nums">
                          <Clock className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                          <span>Tenggat: {deadlineInfo.formatted} WIB</span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 shrink-0 pl-8 sm:pl-0">
                    <span
                      className={`text-xs font-extrabold px-2.5 py-1.5 rounded-xl inline-flex items-center gap-1 whitespace-nowrap tabular-nums ${badgeStyle}`}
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
                        className="btn-primary tactile-btn px-3 py-1.5 text-xs whitespace-nowrap"
                      >
                        <span>Kumpul</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}