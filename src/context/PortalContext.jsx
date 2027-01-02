import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  FEATURE_FLAG_DEFAULTS,
  MAX_RANDOMIZER_HISTORY,
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  createDebouncedFn,
  emitPortalEvent,
  evaluateFeatureFlag,
  evaluateRouteAccess,
  evaluateSemesterLifecycle,
  getActiveTimeBoundedNotices,
  getUpcomingAcademicMilestones,
  maskNim,
  mergeRandomizerHistoryList,
  normalizeEmail,
  normalizeFeatureFlags,
  normalizeKalenderAkademikConfig,
  normalizeRandomizerRecord,
  normalizeSemesterJadwalConfig,
  onPortalEvent,
  readClientHealthSummary,
  readSecureStorageJson,
  readStorageJson,
  removeRandomizerHistoryItem,
  removeStorageKey,
  resolvePortalRouteId,
  sanitizeAvatarUrl,
  sanitizePlainText,
  withTransientRetry,
  writeSecureStorageJson,
} from '../utils/portalUtils';

const GLOBAL_CACHE_KEY = 'sifp013_portal_global_v2';
const LEGACY_GLOBAL_CACHE_KEY = 'sifp013_portal_global_v1';
const TUGAS_CACHE_KEY = 'tugas_kuliah_cache_v1';
const RANDOMIZER_CACHE_KEY = 'sifp013_randomizer_history_v3';
const FORUM_CACHE_KEY = 'sifp013_forum_cache_v2';
const FORUM_PAGE_CACHE_KEY = 'sifp013_forum_cache_v3';
const HOT_FORUM_CACHE_KEY = 'sifp013_forum_hot_cache_v3';
const LEGACY_HOT_FORUM_CACHE_KEY = 'sifp013_forum_hot_cache_v2';
const COMPLETED_TASKS_KEY = 'sifp013_completed_tasks';
const RANDOMIZER_BROADCAST_TOPIC = 'portal-randomizer-broadcast-v1';
const RANDOMIZER_EVENT_DEDUPE_MS = 6000;
const VISIBILITY_SYNC_COOLDOWN_MS = 2500;
const STRICT_MODE_JOIN_DELAY_MS = 60;
const RANDOMIZER_HEAD_CHECK_MS = 8000;
const PREFETCH_COOLDOWN_MS = 20000;
const DAY_MS = 24 * 60 * 60 * 1000;
const EMPTY_ARRAY = [];
const EMPTY_MAP = {};

const DEFAULT_ACTIVE_SEMESTER = PORTAL_IDENTITY.activeSemester;
const DEFAULT_SEMESTER_LIST = Array.from(
  { length: DEFAULT_ACTIVE_SEMESTER },
  (_, idx) => idx + 1
);
const DEFAULT_SEMESTER_CONFIG = normalizeSemesterJadwalConfig({
  list: DEFAULT_SEMESTER_LIST,
  aktif: DEFAULT_ACTIVE_SEMESTER,
});
const DEFAULT_KALENDER_CONFIG = normalizeKalenderAkademikConfig(null);

const ADMIN_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const MAHASISWA_SELECT_COLUMNS =
  'id, no, nim, nama, userId, username, email, nickname, avatar_url';
const TUGAS_SELECT_COLUMNS =
  'id, semester, matkul, judul, deskripsi, deadline, link_kumpul, created_at, kategori, label, tanggal_mulai, jenis_kumpul';
const RANDOMIZER_SELECT_COLUMNS = 'id, judul, groups, created_at';
const RANDOMIZER_HEAD_COLUMNS = 'id, judul';

const PortalContext = createContext(null);

function sanitizeMahasiswaRecord(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const email = normalizeEmail(row.email);
  return {
    id: row.id ?? null,
    no: row.no ?? null,
    nim: sanitizePlainText(row.nim, { maxLen: 32, preserveNewlines: false }),
    nama: sanitizePlainText(row.nama, { maxLen: 120, preserveNewlines: false }),
    userId:
      typeof row.userId === 'string'
        ? sanitizePlainText(row.userId, { maxLen: 64, preserveNewlines: false })
        : null,
    username: sanitizePlainText(row.username, { maxLen: 60, preserveNewlines: false }),
    nickname: sanitizePlainText(row.nickname, { maxLen: 60, preserveNewlines: false }),
    email,
    avatar_url: row.avatar_url ? sanitizeAvatarUrl(row.avatar_url) || null : null,
    ...(row.verified_at !== undefined
      ? { verified_at: typeof row.verified_at === 'string' ? row.verified_at : null }
      : {}),
    ...(row.jabatan !== undefined
      ? { jabatan: sanitizePlainText(row.jabatan, { maxLen: 80, preserveNewlines: false }) }
      : {}),
    ...(row.panitia_kegiatan_id !== undefined
      ? { panitia_kegiatan_id: row.panitia_kegiatan_id }
      : {}),
  };
}

function sanitizeTugasRecord(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const rawId = sanitizePlainText(String(row.rawId ?? row.id ?? ''), {
    maxLen: 80,
    preserveNewlines: false,
  });
  if (!rawId) return null;

  const semesterNum = Number(row.semester);
  const matkul =
    sanitizePlainText(row.matkul || row.mata_kuliah || 'Umum', {
      maxLen: 90,
      preserveNewlines: false,
    }) || 'Umum';

  return {
    id: `tugas_kuliah-${rawId}`,
    rawId,
    semester:
      Number.isInteger(semesterNum) && semesterNum >= 1 && semesterNum <= 14
        ? semesterNum
        : null,
    matkul,
    mata_kuliah: matkul,
    judul:
      sanitizePlainText(row.judul || 'Tugas Tanpa Judul', {
        maxLen: 140,
        preserveNewlines: false,
      }) || 'Tugas Tanpa Judul',
    deskripsi: row.deskripsi ? sanitizePlainText(row.deskripsi, { maxLen: 450 }) : '',
    deadline: row.deadline || null,
    link_kumpul: typeof row.link_kumpul === 'string' ? row.link_kumpul.trim() : null,
    created_at: row.created_at || null,
    kategori:
      sanitizePlainText(row.kategori || 'Mentari', {
        maxLen: 40,
        preserveNewlines: false,
      }) || 'Mentari',
    label: sanitizePlainText(row.label || '', { maxLen: 40, preserveNewlines: false }),
    tanggal_mulai: row.tanggal_mulai || null,
    jenis_kumpul:
      sanitizePlainText(row.jenis_kumpul || 'mentari', {
        maxLen: 32,
        preserveNewlines: false,
      }) || 'mentari',
  };
}

function normalizeTugasList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const deduped = [];
  const seenKeys = new Set();

  for (let i = 0; i < rawList.length; i += 1) {
    const item = sanitizeTugasRecord(rawList[i]);
    if (!item) continue;
    const dedupeKey = `${item.rawId}::${item.judul.toLowerCase()}::${item.deadline || ''}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    deduped.push(item);
  }

  return deduped;
}

function normalizeRandomizerList(rawList) {
  if (!Array.isArray(rawList)) return [];
  return mergeRandomizerHistoryList([], rawList, MAX_RANDOMIZER_HISTORY);
}

// Minimisasi data UU PDP: sensor NIM pada riwayat_randomizer saat Mode Tamu (!isLoggedIn)
function sanitizeRandomizerForViewer(rawList, isGuestViewer = false) {
  const normalized = normalizeRandomizerList(rawList);
  if (!isGuestViewer) return normalized;
  return normalized.map((item) => ({
    ...item,
    groups: (Array.isArray(item.groups) ? item.groups : []).map((grp) => ({
      ...grp,
      anggota: (Array.isArray(grp.anggota) ? grp.anggota : []).map((member) => ({
        ...member,
        nim: member.nim ? maskNim(member.nim) : '',
      })),
    })),
  }));
}

function sanitizePrefetchedForumThread(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.is_mention_only) return null;
  const isAnonymous = Boolean(row.is_anonymous);
  return {
    ...row,
    author_email: isAnonymous ? '' : normalizeEmail(row.author_email),
    author_name: isAnonymous ? 'Mahasiswa Anonim' : row.author_name,
    is_anonymous: isAnonymous,
    is_mention_only: false,
    mentioned_emails: [],
  };
}

function sanitizePrefetchedForumComment(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const isAnonymous = Boolean(row.is_anonymous);
  return {
    ...row,
    author_email: isAnonymous ? '' : normalizeEmail(row.author_email),
    author_name: isAnonymous ? 'Mahasiswa Anonim' : row.author_name,
    is_anonymous: isAnonymous,
  };
}

function readStandaloneRandomizerCache(isGuestViewer = false) {
  const raw = readSecureStorageJson(RANDOMIZER_CACHE_KEY, null);
  if (!raw) return [];
  if (Array.isArray(raw)) return sanitizeRandomizerForViewer(raw, isGuestViewer);
  if (typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.items)) {
    return sanitizeRandomizerForViewer(raw.items, isGuestViewer);
  }
  return [];
}

function writeStandaloneRandomizerCache(list, isGuestViewer = false) {
  writeSecureStorageJson(RANDOMIZER_CACHE_KEY, {
    items: sanitizeRandomizerForViewer(list, isGuestViewer),
    cachedAt: Date.now(),
  });
}

function buildRandomizerHeadSig(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  return rows
    .slice(0, 5)
    .map(
      (r) =>
        `${String(r?.id ?? '').trim()}|${sanitizePlainText(r?.judul || 'Pembagian Kelompok', {
          maxLen: 120,
          preserveNewlines: false,
        })}`
    )
    .join(';;');
}

function buildRandomizerEventSig(type, id, record = null) {
  const cleanType = String(type || '').toUpperCase();
  const cleanId = String(id || record?.id || '').trim();
  if (!cleanType || !cleanId) return '';
  if (cleanType === 'DELETE') return `DELETE:${cleanId}`;
  return `${cleanType}:${cleanId}:${record?.judul || ''}:${record?.total_peserta || 0}`;
}

function detectRandomizerListDiff(prevList, nextList) {
  const prevMap = new Map(
    (Array.isArray(prevList) ? prevList : []).map((item) => [String(item.id), item])
  );
  const nextMap = new Map(
    (Array.isArray(nextList) ? nextList : []).map((item) => [String(item.id), item])
  );

  for (const item of nextList) {
    if (!prevMap.has(String(item.id))) {
      return { type: 'INSERT', id: String(item.id), record: item };
    }
  }

  for (const item of nextList) {
    const oldItem = prevMap.get(String(item.id));
    if (
      oldItem &&
      (oldItem.judul !== item.judul ||
        oldItem.jumlah_kelompok !== item.jumlah_kelompok ||
        oldItem.total_peserta !== item.total_peserta)
    ) {
      return { type: 'UPDATE', id: String(item.id), record: item };
    }
  }

  for (const [oldId] of prevMap.entries()) {
    if (!nextMap.has(oldId)) {
      return { type: 'DELETE', id: oldId, record: null };
    }
  }

  return null;
}

function buildMahasiswaMap(list) {
  const map = {};
  if (!Array.isArray(list)) return map;
  for (let i = 0; i < list.length; i += 1) {
    const clean = sanitizeMahasiswaRecord(list[i]);
    if (clean?.email && !FORBIDDEN_KEYS.has(clean.email)) {
      map[clean.email] = clean;
    }
  }
  return map;
}

function getScopedDoneKeys(userEmail) {
  const cleanEmail = normalizeEmail(userEmail);
  const scope = cleanEmail || 'guest';
  return {
    doneMapKey: `sifp013_tugas_done_v3_${scope}`,
    legacyDoneIdsKey: cleanEmail ? `tugas_done_${cleanEmail}` : 'tugas_done_guest',
  };
}

function collectLocalCompletedIds(userEmail) {
  const doneSet = new Set();
  const cleanEmail = normalizeEmail(userEmail);
  if (!cleanEmail) return doneSet;

  const { doneMapKey, legacyDoneIdsKey } = getScopedDoneKeys(cleanEmail);

  const legacyCompletedMap = readSecureStorageJson(COMPLETED_TASKS_KEY, null);
  if (
    legacyCompletedMap &&
    typeof legacyCompletedMap === 'object' &&
    !Array.isArray(legacyCompletedMap)
  ) {
    Object.entries(legacyCompletedMap).forEach(([k, val]) => {
      if (val) doneSet.add(String(k));
    });
  }

  const scopedDoneMap = readStorageJson(doneMapKey, null);
  if (scopedDoneMap && typeof scopedDoneMap === 'object' && !Array.isArray(scopedDoneMap)) {
    Object.entries(scopedDoneMap).forEach(([k, entry]) => {
      if (entry === true || (entry && typeof entry === 'object' && entry.done === true)) {
        doneSet.add(String(k));
      }
    });
  }

  const legacyIds = readStorageJson(legacyDoneIdsKey, null);
  if (Array.isArray(legacyIds)) {
    legacyIds.forEach((id) => {
      const cleanId = String(id ?? '').trim();
      if (cleanId) doneSet.add(cleanId);
    });
  }

  return doneSet;
}

function readGlobalCache(allowMahasiswa = false) {
  const currentRaw = readSecureStorageJson(GLOBAL_CACHE_KEY, null);
  const legacyRaw = currentRaw ? null : readSecureStorageJson(LEGACY_GLOBAL_CACHE_KEY, null);
  if (legacyRaw) {
    removeStorageKey(LEGACY_GLOBAL_CACHE_KEY);
  }

  const raw = currentRaw || legacyRaw;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const semesterConfig = normalizeSemesterJadwalConfig(
    raw.semesterConfig || { list: raw.daftarSemester, aktif: raw.aktifSmt }
  );
  const kalenderAkademik = normalizeKalenderAkademikConfig(raw.kalenderAkademik);

  const safeMhsList =
    allowMahasiswa && Array.isArray(raw.mahasiswaList)
      ? raw.mahasiswaList.map(sanitizeMahasiswaRecord).filter(Boolean)
      : [];

  let cachedTugasList = Array.isArray(raw.tugasList) ? normalizeTugasList(raw.tugasList) : [];
  if (cachedTugasList.length === 0) {
    const tugasCache = readSecureStorageJson(TUGAS_CACHE_KEY, null);
    if (tugasCache && Array.isArray(tugasCache.tugasList)) {
      cachedTugasList = normalizeTugasList(tugasCache.tugasList);
    }
  }

  let cachedRandomizer = Array.isArray(raw.randomizerHistory)
    ? sanitizeRandomizerForViewer(raw.randomizerHistory, !allowMahasiswa)
    : [];
  if (cachedRandomizer.length === 0) {
    cachedRandomizer = readStandaloneRandomizerCache(!allowMahasiswa);
  }

  return {
    daftarSemester: semesterConfig.list,
    aktifSmt: semesterConfig.aktif,
    semesterConfig,
    kalenderAkademik,
    matkulList: Array.isArray(raw.matkulList) ? raw.matkulList : [],
    mahasiswaList: safeMhsList,
    tugasList: cachedTugasList,
    randomizerHistory: cachedRandomizer,
    fiturKelas: normalizeFeatureFlags(raw.fiturKelas),
  };
}

export function PortalProvider({
  children,
  authReady = true,
  userEmail,
  userId,
  isAdmin: isAdminProp,
  hasAdminAccess: hasAdminAccessProp,
  adminAccessLoading = false,
  isAuthenticated,
  uiHandlers = {},
}) {
  const hasExplicitAuthProp =
    typeof isAuthenticated === 'boolean' || userEmail !== undefined;

  const [sessionEmail, setSessionEmail] = useState(() => normalizeEmail(userEmail));
  const [sessionUserId, setSessionUserId] = useState(() =>
    userId && UUID_PATTERN.test(String(userId).trim()) ? String(userId).trim() : null
  );

  useEffect(() => {
    if (!isSupabaseConfigured || (userEmail !== undefined && userId !== undefined)) {
      return undefined;
    }

    let active = true;

    const syncFromSession = (session) => {
      if (!active) return;
      if (userEmail === undefined) {
        setSessionEmail(normalizeEmail(session?.user?.email));
      }
      if (userId === undefined) {
        const uid = session?.user?.id;
        setSessionUserId(
          uid && UUID_PATTERN.test(String(uid).trim()) ? String(uid).trim() : null
        );
      }
    };

    supabase.auth
      .getSession()
      .then(({ data }) => syncFromSession(data?.session))
      .catch(() => syncFromSession(null));

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      syncFromSession(session);
    });

    return () => {
      active = false;
      subscription?.unsubscribe();
    };
  }, [userEmail, userId]);

  const effectiveEmail =
    userEmail !== undefined ? normalizeEmail(userEmail) : sessionEmail;
  const isLoggedIn =
    typeof isAuthenticated === 'boolean'
      ? isAuthenticated
      : hasExplicitAuthProp
      ? Boolean(effectiveEmail)
      : Boolean(sessionEmail);
  const rawUid = userId !== undefined ? userId : sessionUserId;
  const effectiveUserId =
    isLoggedIn && rawUid && UUID_PATTERN.test(String(rawUid).trim())
      ? String(rawUid).trim()
      : null;
  const effectiveIsAdmin =
    typeof isAdminProp === 'boolean'
      ? isAdminProp
      : Boolean(isLoggedIn && effectiveEmail && effectiveEmail === ADMIN_EMAIL);
  const effectiveHasAdminAccess =
    typeof hasAdminAccessProp === 'boolean' ? hasAdminAccessProp : effectiveIsAdmin;

  const [initial] = useState(() => readGlobalCache(isLoggedIn));

  const [semesterConfig, setSemesterConfig] = useState(
    () => initial?.semesterConfig || DEFAULT_SEMESTER_CONFIG
  );
  const [kalenderAkademik, setKalenderAkademik] = useState(
    () => initial?.kalenderAkademik || DEFAULT_KALENDER_CONFIG
  );
  const [daftarSemester, setDaftarSemester] = useState(
    () => initial?.daftarSemester || [...DEFAULT_SEMESTER_LIST]
  );
  const [aktifSmt, setAktifSmt] = useState(
    () => initial?.aktifSmt || DEFAULT_ACTIVE_SEMESTER
  );
  const [matkulList, setMatkulList] = useState(initial?.matkulList || []);
  const [mahasiswaList, setMahasiswaList] = useState(initial?.mahasiswaList || []);
  const [mahasiswaMap, setMahasiswaMap] = useState(() =>
    buildMahasiswaMap(initial?.mahasiswaList || [])
  );
  const [tugasList, setTugasList] = useState(initial?.tugasList || []);
  const [randomizerHistory, setRandomizerHistory] = useState(
    () => initial?.randomizerHistory || []
  );
  const [randomizerRealtimeStatus, setRandomizerRealtimeStatus] = useState(() => {
    if (!isSupabaseConfigured) return 'offline';
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
    return 'connecting';
  });
  const [dbDoneTugasIds, setDbDoneTugasIds] = useState([]);
  const [localDoneState, setLocalDoneState] = useState(() => ({
    email: effectiveEmail,
    ids: Array.from(collectLocalCompletedIds(effectiveEmail)),
  }));
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [fiturKelas, setFiturKelas] = useState(
    initial?.fiturKelas || { ...FEATURE_FLAG_DEFAULTS }
  );
  const [globalLoading, setGlobalLoading] = useState(!initial && isSupabaseConfigured);

  const isMountedRef = useRef(true);
  const isLoggedInRef = useRef(isLoggedIn);
  const hasLoadedRandomizerRef = useRef(Boolean(initial?.randomizerHistory?.length));
  const fetchSeqRef = useRef(0);
  const tugasSeqRef = useRef(0);
  const randomizerSeqRef = useRef(0);
  const globalInflightRef = useRef(null);
  const tugasInflightRef = useRef(null);
  const headCheckInflightRef = useRef(false);
  const broadcastChannelRef = useRef(null);
  const processedRandomizerEventsRef = useRef(new Map());
  const lastVisibilitySyncRef = useRef(0);
  const prefetchTimestampsRef = useRef({});
  const prefetchInflightRef = useRef(new Set());
  const latestSnapshotRef = useRef({
    daftarSemester: initial?.daftarSemester || [...DEFAULT_SEMESTER_LIST],
    aktifSmt: initial?.aktifSmt || DEFAULT_ACTIVE_SEMESTER,
    semesterConfig: initial?.semesterConfig || DEFAULT_SEMESTER_CONFIG,
    kalenderAkademik: initial?.kalenderAkademik || DEFAULT_KALENDER_CONFIG,
    matkulList: initial?.matkulList || [],
    mahasiswaList: initial?.mahasiswaList || [],
    mahasiswaMap: buildMahasiswaMap(initial?.mahasiswaList || []),
    tugasList: initial?.tugasList || [],
    randomizerHistory: initial?.randomizerHistory || [],
    fiturKelas: initial?.fiturKelas || { ...FEATURE_FLAG_DEFAULTS },
  });

  const uiHandlersRef = useRef(uiHandlers);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    isLoggedInRef.current = isLoggedIn;
  }, [isLoggedIn]);

  useEffect(() => {
    uiHandlersRef.current = uiHandlers;
  }, [uiHandlers]);

  // Ticker ringan 60 detik untuk memutakhirkan hitung mundur tugas, notice, kalender & mode libur
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNowMs(Date.now());
    };
    const intervalId = window.setInterval(tick, 60000);
    document.addEventListener('visibilitychange', tick, { passive: true });
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const persistGlobalSnapshot = useCallback((snap, includeMahasiswa) => {
    const safeList = includeMahasiswa
      ? Array.isArray(snap.mahasiswaList)
        ? snap.mahasiswaList
        : Object.values(snap.mahasiswaMap || {})
      : [];

    writeSecureStorageJson(GLOBAL_CACHE_KEY, {
      daftarSemester: snap.daftarSemester,
      aktifSmt: snap.aktifSmt,
      semesterConfig: snap.semesterConfig,
      kalenderAkademik: snap.kalenderAkademik,
      matkulList: snap.matkulList,
      mahasiswaList: safeList,
      tugasList: snap.tugasList,
      randomizerHistory: sanitizeRandomizerForViewer(
        snap.randomizerHistory,
        !includeMahasiswa
      ),
      fiturKelas: snap.fiturKelas,
    });
  }, []);

  const markRandomizerEventProcessed = useCallback((sig) => {
    if (!sig) return false;
    const now = Date.now();
    const map = processedRandomizerEventsRef.current;
    map.forEach((ts, key) => {
      if (now - ts > RANDOMIZER_EVENT_DEDUPE_MS * 2) {
        map.delete(key);
      }
    });
    const prevTs = map.get(sig);
    if (prevTs && now - prevTs < RANDOMIZER_EVENT_DEDUPE_MS) {
      return false;
    }
    map.set(sig, now);
    return true;
  }, []);

  const applyRandomizerEventToState = useCallback(
    ({ type, record = null, id = '', source = 'realtime' } = {}) => {
      const eventType = String(type || '').toUpperCase();
      const normalized = record ? normalizeRandomizerRecord(record) : null;
      const targetId = String(id || normalized?.id || '').trim();
      if (!eventType || !targetId) return false;

      const sig = buildRandomizerEventSig(eventType, targetId, normalized);
      if (!markRandomizerEventProcessed(sig)) {
        return false;
      }

      const isGuestViewer = !isLoggedInRef.current;
      const viewerRecord = normalized
        ? sanitizeRandomizerForViewer([normalized], isGuestViewer)[0] || null
        : null;

      const prevSnap = latestSnapshotRef.current;
      let nextHistory = Array.isArray(prevSnap.randomizerHistory)
        ? sanitizeRandomizerForViewer(prevSnap.randomizerHistory, isGuestViewer)
        : [];

      if ((eventType === 'INSERT' || eventType === 'UPDATE') && viewerRecord) {
        nextHistory = mergeRandomizerHistoryList(
          nextHistory,
          viewerRecord,
          MAX_RANDOMIZER_HISTORY
        );
      } else if (eventType === 'DELETE') {
        nextHistory = removeRandomizerHistoryItem(nextHistory, targetId);
      } else {
        return false;
      }

      const nextSnap = {
        ...prevSnap,
        randomizerHistory: nextHistory,
      };
      latestSnapshotRef.current = nextSnap;
      hasLoadedRandomizerRef.current = true;
      setRandomizerHistory(nextHistory);
      persistGlobalSnapshot(nextSnap, isLoggedInRef.current);
      writeStandaloneRandomizerCache(nextHistory, isGuestViewer);

      emitPortalEvent(PORTAL_EVENTS.RANDOMIZER_UPDATED, {
        type: eventType,
        id: targetId,
        record: viewerRecord,
        source,
        ts: Date.now(),
      });
      return true;
    },
    [markRandomizerEventProcessed, persistGlobalSnapshot]
  );

  // Pembaruan optimistik profil (avatar & nickname) langsung ke state global & cache lintas tab
  const patchLocalProfile = useCallback(
    (patch = {}) => {
      if (!isLoggedIn || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return;
      }

      const targetEmail = normalizeEmail(patch.email || effectiveEmail);
      const targetUid =
        typeof patch.userId === 'string' && patch.userId.trim()
          ? patch.userId.trim()
          : effectiveUserId;

      if (!targetEmail && !targetUid) return;

      const hasNick = patch.nickname !== undefined;
      const nextNick = hasNick
        ? sanitizePlainText(patch.nickname || '', { maxLen: 60, preserveNewlines: false })
        : undefined;

      const hasAvatar = patch.avatar_url !== undefined || patch.avatarUrl !== undefined;
      const rawAvatar = patch.avatar_url !== undefined ? patch.avatar_url : patch.avatarUrl;
      const nextAvatar = hasAvatar
        ? rawAvatar
          ? sanitizeAvatarUrl(rawAvatar) || null
          : null
        : undefined;

      if (!hasNick && !hasAvatar) return;

      const prevSnap = latestSnapshotRef.current;
      const prevList = Array.isArray(prevSnap.mahasiswaList) ? prevSnap.mahasiswaList : [];
      if (prevList.length === 0) return;

      let changed = false;
      const nextList = prevList.map((m) => {
        if (!m || typeof m !== 'object') return m;
        const matchUid = Boolean(targetUid && m.userId && m.userId === targetUid);
        const matchEmail = Boolean(targetEmail && normalizeEmail(m.email) === targetEmail);
        if (!matchUid && !matchEmail) return m;

        const updated = {
          ...m,
          ...(hasNick ? { nickname: nextNick } : {}),
          ...(hasAvatar ? { avatar_url: nextAvatar } : {}),
        };
        if (updated.nickname !== m.nickname || updated.avatar_url !== m.avatar_url) {
          changed = true;
        }
        return updated;
      });

      if (!changed) return;

      const nextMap = buildMahasiswaMap(nextList);
      const nextSnap = {
        ...prevSnap,
        mahasiswaList: nextList,
        mahasiswaMap: nextMap,
      };
      latestSnapshotRef.current = nextSnap;

      setMahasiswaList(nextList);
      setMahasiswaMap(nextMap);
      persistGlobalSnapshot(nextSnap, true);
    },
    [isLoggedIn, effectiveEmail, effectiveUserId, persistGlobalSnapshot]
  );

  // Sinkronisasi optimistik mutasi arsip randomizer (INSERT / UPDATE / DELETE)
  const syncLocalRandomizerMutation = useCallback(
    ({ type, record = null, id = '' } = {}) => {
      const eventType = String(type || '').toUpperCase();
      const normalized = record ? normalizeRandomizerRecord(record) : null;
      const targetId = String(id || normalized?.id || '').trim();
      if (!eventType || !targetId) return;

      applyRandomizerEventToState({
        type: eventType,
        record: normalized,
        id: targetId,
        source: 'local',
      });

      const bcChannel = broadcastChannelRef.current;
      if (bcChannel && typeof bcChannel.send === 'function') {
        try {
          Promise.resolve(
            bcChannel.send({
              type: 'broadcast',
              event: 'randomizer_sync',
              payload: {
                type: eventType,
                id: targetId,
                ts: Date.now(),
              },
            })
          ).catch(() => {});
        } catch {
          // Abaikan jika WebSocket sedang offline
        }
      }
    },
    [applyRandomizerEventToState]
  );

  // Sinkronisasi khusus riwayat_randomizer
  const refreshRandomizerData = useCallback(
    async ({ emitDiff = false } = {}) => {
      if (!isSupabaseConfigured) return latestSnapshotRef.current.randomizerHistory || [];

      const seq = ++randomizerSeqRef.current;

      try {
        const { data, error } = await withTransientRetry(() =>
          supabase
            .from('riwayat_randomizer')
            .select(RANDOMIZER_SELECT_COLUMNS)
            .order('created_at', { ascending: false })
            .limit(MAX_RANDOMIZER_HISTORY)
        );

        if (!isMountedRef.current || seq !== randomizerSeqRef.current) {
          return latestSnapshotRef.current.randomizerHistory || [];
        }

        if (!error && Array.isArray(data)) {
          const isGuestViewer = !isLoggedInRef.current;
          const prevHistory = latestSnapshotRef.current.randomizerHistory || [];
          const nextHistory = sanitizeRandomizerForViewer(data, isGuestViewer);
          const diff =
            emitDiff && hasLoadedRandomizerRef.current
              ? detectRandomizerListDiff(prevHistory, nextHistory)
              : null;

          const nextSnap = {
            ...latestSnapshotRef.current,
            randomizerHistory: nextHistory,
          };
          latestSnapshotRef.current = nextSnap;
          hasLoadedRandomizerRef.current = true;
          setRandomizerHistory(nextHistory);
          persistGlobalSnapshot(nextSnap, !isGuestViewer);
          writeStandaloneRandomizerCache(nextHistory, isGuestViewer);

          if (diff) {
            const sig = buildRandomizerEventSig(diff.type, diff.id, diff.record);
            if (markRandomizerEventProcessed(sig)) {
              emitPortalEvent(PORTAL_EVENTS.RANDOMIZER_UPDATED, {
                ...diff,
                source: 'sync',
                ts: Date.now(),
              });
            }
          }

          return nextHistory;
        }
      } catch {
        // Pertahankan cache terakhir saat koneksi bermasalah
      }

      return latestSnapshotRef.current.randomizerHistory || [];
    },
    [markRandomizerEventProcessed, persistGlobalSnapshot]
  );

  // Sinkronisasi khusus tugas_kuliah & tugas_mahasiswa (dengan in-flight coalescing & transient retry)
  const refreshTugasData = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    if (tugasInflightRef.current) return tugasInflightRef.current;

    const seq = ++tugasSeqRef.current;

    const taskPromise = (async () => {
      try {
        const [tugasOutcome, doneOutcome] = await Promise.all([
          withTransientRetry(() =>
            supabase
              .from('tugas_kuliah')
              .select(TUGAS_SELECT_COLUMNS)
              .order('deadline', { ascending: true })
          ),
          isLoggedIn && effectiveUserId
            ? withTransientRetry(() =>
                supabase
                  .from('tugas_mahasiswa')
                  .select('done_ids')
                  .eq('user_id', effectiveUserId)
                  .maybeSingle()
              )
            : Promise.resolve({ data: null, error: null }),
        ]);

        if (!isMountedRef.current || seq !== tugasSeqRef.current) return;

        if (!tugasOutcome?.error && Array.isArray(tugasOutcome?.data)) {
          const nextTugas = normalizeTugasList(tugasOutcome.data);
          setTugasList(nextTugas);

          const nextSnap = {
            ...latestSnapshotRef.current,
            tugasList: nextTugas,
          };
          latestSnapshotRef.current = nextSnap;
          persistGlobalSnapshot(nextSnap, isLoggedIn);
        }

        if (isLoggedIn && effectiveUserId) {
          if (!doneOutcome?.error) {
            const nextDone = Array.isArray(doneOutcome?.data?.done_ids)
              ? doneOutcome.data.done_ids
                  .map((id) => String(id ?? '').trim())
                  .filter(Boolean)
              : [];
            setDbDoneTugasIds(nextDone);
          }
        } else {
          setDbDoneTugasIds([]);
        }
      } catch {
        // Pertahankan cache terakhir saat koneksi bermasalah
      } finally {
        if (tugasInflightRef.current === taskPromise) {
          tugasInflightRef.current = null;
        }
      }
    })();

    tugasInflightRef.current = taskPromise;
    return taskPromise;
  }, [isLoggedIn, effectiveUserId, persistGlobalSnapshot]);

  // Sinkronisasi data global (dengan in-flight coalescing & transient retry)
  const refreshGlobalData = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    if (globalInflightRef.current) return globalInflightRef.current;

    const seq = ++fetchSeqRef.current;

    const globalPromise = (async () => {
      try {
        const [
          pengaturanOutcome,
          matkulOutcome,
          mhsOutcome,
          tugasOutcome,
          doneOutcome,
          randomizerOutcome,
        ] = await Promise.all([
          withTransientRetry(() =>
            supabase
              .from('pengaturan')
              .select('id, data')
              .in('id', ['semester_jadwal', 'fitur_kelas', 'kalender_akademik'])
          ),
          withTransientRetry(() =>
            supabase
              .from('matkul')
              .select('id, nama, dosen, semester, modul')
              .order('nama', { ascending: true })
          ),
          isLoggedIn
            ? withTransientRetry(() =>
                supabase
                  .from('mahasiswa')
                  .select(MAHASISWA_SELECT_COLUMNS)
                  .order('nama', { ascending: true })
              )
            : Promise.resolve({ data: [], error: null }),
          withTransientRetry(() =>
            supabase
              .from('tugas_kuliah')
              .select(TUGAS_SELECT_COLUMNS)
              .order('deadline', { ascending: true })
          ),
          isLoggedIn && effectiveUserId
            ? withTransientRetry(() =>
                supabase
                  .from('tugas_mahasiswa')
                  .select('done_ids')
                  .eq('user_id', effectiveUserId)
                  .maybeSingle()
              )
            : Promise.resolve({ data: null, error: null }),
          withTransientRetry(() =>
            supabase
              .from('riwayat_randomizer')
              .select(RANDOMIZER_SELECT_COLUMNS)
              .order('created_at', { ascending: false })
              .limit(MAX_RANDOMIZER_HISTORY)
          ),
        ]);

        if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

        const prevSnap = latestSnapshotRef.current;
        const isGuestViewer = !isLoggedInRef.current;

        const pengaturanRows =
          !pengaturanOutcome?.error && Array.isArray(pengaturanOutcome?.data)
            ? pengaturanOutcome.data
            : null;
        const setRes = pengaturanRows?.find((r) => r?.id === 'semester_jadwal');
        const fiturRes = pengaturanRows?.find((r) => r?.id === 'fitur_kelas');
        const kalenderRes = pengaturanRows?.find((r) => r?.id === 'kalender_akademik');

        const nextSemesterConfig = pengaturanRows
          ? normalizeSemesterJadwalConfig(setRes?.data)
          : prevSnap.semesterConfig;
        const nextKalenderAkademik = pengaturanRows
          ? normalizeKalenderAkademikConfig(kalenderRes?.data)
          : prevSnap.kalenderAkademik;
        const nextSmtList = nextSemesterConfig.list;
        const nextAktifSmt = nextSemesterConfig.aktif;

        const nextMatkul =
          !matkulOutcome?.error && Array.isArray(matkulOutcome?.data)
            ? matkulOutcome.data
            : prevSnap.matkulList;

        const nextTugas =
          !tugasOutcome?.error && Array.isArray(tugasOutcome?.data)
            ? normalizeTugasList(tugasOutcome.data)
            : prevSnap.tugasList;

        const hasFreshRandomizer =
          !randomizerOutcome?.error && Array.isArray(randomizerOutcome?.data);
        const nextRandomizer = hasFreshRandomizer
          ? sanitizeRandomizerForViewer(randomizerOutcome.data, isGuestViewer)
          : sanitizeRandomizerForViewer(prevSnap.randomizerHistory, isGuestViewer);
        const randDiff =
          hasFreshRandomizer && hasLoadedRandomizerRef.current
            ? detectRandomizerListDiff(prevSnap.randomizerHistory || [], nextRandomizer)
            : null;

        let nextMhsList = [];
        let nextMhsMap = {};
        if (!isGuestViewer) {
          if (!mhsOutcome?.error && Array.isArray(mhsOutcome?.data)) {
            nextMhsList = mhsOutcome.data.map(sanitizeMahasiswaRecord).filter(Boolean);
            nextMhsMap = buildMahasiswaMap(nextMhsList);
          } else {
            nextMhsList = Array.isArray(prevSnap.mahasiswaList) ? prevSnap.mahasiswaList : [];
            nextMhsMap = prevSnap.mahasiswaMap;
          }
        }

        if (!isGuestViewer && effectiveUserId) {
          if (!doneOutcome?.error) {
            const nextDone = Array.isArray(doneOutcome?.data?.done_ids)
              ? doneOutcome.data.done_ids
                  .map((id) => String(id ?? '').trim())
                  .filter(Boolean)
              : [];
            setDbDoneTugasIds(nextDone);
          }
        } else {
          setDbDoneTugasIds([]);
        }

        const nextFitur = pengaturanRows
          ? normalizeFeatureFlags(fiturRes?.data)
          : prevSnap.fiturKelas;

        const nextSnap = {
          daftarSemester: nextSmtList,
          aktifSmt: nextAktifSmt,
          semesterConfig: nextSemesterConfig,
          kalenderAkademik: nextKalenderAkademik,
          matkulList: nextMatkul,
          mahasiswaList: nextMhsList,
          mahasiswaMap: nextMhsMap,
          tugasList: nextTugas,
          randomizerHistory: nextRandomizer,
          fiturKelas: nextFitur,
        };
        latestSnapshotRef.current = nextSnap;
        if (hasFreshRandomizer) hasLoadedRandomizerRef.current = true;

        setSemesterConfig(nextSemesterConfig);
        setKalenderAkademik(nextKalenderAkademik);
        setDaftarSemester(nextSmtList);
        setAktifSmt(nextAktifSmt);
        setMatkulList(nextMatkul);
        setMahasiswaList(nextMhsList);
        setMahasiswaMap(nextMhsMap);
        setTugasList(nextTugas);
        setRandomizerHistory(nextRandomizer);
        setFiturKelas(nextFitur);

        persistGlobalSnapshot(nextSnap, !isGuestViewer);
        writeStandaloneRandomizerCache(nextRandomizer, isGuestViewer);

        if (randDiff) {
          const sig = buildRandomizerEventSig(randDiff.type, randDiff.id, randDiff.record);
          if (markRandomizerEventProcessed(sig)) {
            emitPortalEvent(PORTAL_EVENTS.RANDOMIZER_UPDATED, {
              ...randDiff,
              source: 'sync',
              ts: Date.now(),
            });
          }
        }
      } catch {
        // Pertahankan cache terakhir jika terjadi gangguan jaringan
      } finally {
        if (globalInflightRef.current === globalPromise) {
          globalInflightRef.current = null;
        }
        if (isMountedRef.current && seq === fetchSeqRef.current) {
          setGlobalLoading(false);
        }
      }
    })();

    globalInflightRef.current = globalPromise;
    return globalPromise;
  }, [isLoggedIn, effectiveUserId, markRandomizerEventProcessed, persistGlobalSnapshot]);

  // Efek 1: Kanal Realtime + Broadcast + Fallback Head-Check (hanya aktif saat WebSocket tidak live)
  useEffect(() => {
    if (!isSupabaseConfigured || !authReady) return undefined;

    let cancelled = false;
    let randomizerDbChannel = null;
    let broadcastChannel = null;
    let dbChannelLive = false;
    let broadcastChannelLive = false;

    const debouncedRandomizerRefresh = createDebouncedFn((opts) => {
      refreshRandomizerData(opts);
    }, 220);

    const updateRandomizerLiveStatus = (fallbackStatus = 'connecting') => {
      if (!isMountedRef.current || cancelled) return;
      if (dbChannelLive || broadcastChannelLive) {
        setRandomizerRealtimeStatus('live');
      } else {
        setRandomizerRealtimeStatus(fallbackStatus);
      }
    };

    const fetchAndApplySingleRandomizerRow = async (eventType, targetId) => {
      if (!targetId) {
        debouncedRandomizerRefresh({ emitDiff: true });
        return;
      }
      try {
        const { data, error } = await supabase
          .from('riwayat_randomizer')
          .select(RANDOMIZER_SELECT_COLUMNS)
          .eq('id', targetId)
          .maybeSingle();

        if (!isMountedRef.current || cancelled) return;

        if (!error && data) {
          const clean = normalizeRandomizerRecord(data);
          if (clean && clean.groups.length > 0) {
            applyRandomizerEventToState({
              type: eventType,
              record: clean,
              id: clean.id,
              source: 'realtime',
            });
            return;
          }
        }
        debouncedRandomizerRefresh({ emitDiff: true });
      } catch {
        debouncedRandomizerRefresh({ emitDiff: true });
      }
    };

    const handleRealtimeRandomizerChange = (payload) => {
      if (!isMountedRef.current || cancelled) return;
      const eventType = String(payload?.eventType || '').toUpperCase();

      if (eventType === 'DELETE') {
        const deletedId = String(payload?.old?.id || '').trim();
        if (!deletedId) {
          debouncedRandomizerRefresh({ emitDiff: true });
          return;
        }
        applyRandomizerEventToState({
          type: 'DELETE',
          record: null,
          id: deletedId,
          source: 'realtime',
        });
        return;
      }

      if (eventType === 'INSERT' || eventType === 'UPDATE') {
        const cleanRecord = normalizeRandomizerRecord(payload?.new);
        if (cleanRecord && cleanRecord.groups.length > 0) {
          applyRandomizerEventToState({
            type: eventType,
            record: cleanRecord,
            id: cleanRecord.id,
            source: 'realtime',
          });
          return;
        }
        const fallbackId = String(payload?.new?.id || '').trim();
        void fetchAndApplySingleRandomizerRow(eventType, fallbackId);
        return;
      }

      debouncedRandomizerRefresh({ emitDiff: true });
    };

    const handleBroadcastRandomizerSignal = ({ payload } = {}) => {
      if (!isMountedRef.current || cancelled || !payload || typeof payload !== 'object') return;
      const eventType = String(payload.type || '').toUpperCase();
      const targetId = sanitizePlainText(String(payload.id || ''), {
        maxLen: 80,
        preserveNewlines: false,
      });
      if (!eventType || !targetId) return;

      if (eventType === 'DELETE') {
        applyRandomizerEventToState({
          type: 'DELETE',
          record: null,
          id: targetId,
          source: 'realtime',
        });
      } else if (eventType === 'INSERT' || eventType === 'UPDATE') {
        void fetchAndApplySingleRandomizerRow(eventType, targetId);
      }
    };

    const initRealtimeChannels = async () => {
      if (cancelled || !isMountedRef.current) return;

      if (isLoggedIn) {
        try {
          const { data } = await supabase.auth.getSession();
          if (data?.session?.access_token && typeof supabase.realtime?.setAuth === 'function') {
            await supabase.realtime.setAuth(data.session.access_token);
          }
        } catch {
          // Lanjutkan subscribe dengan token aktif saat ini
        }
      }

      if (cancelled || !isMountedRef.current) return;

      const scope = isLoggedIn ? 'auth' : 'guest';
      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      randomizerDbChannel = supabase
        .channel(`portal-randomizer-db-${scope}-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'riwayat_randomizer' },
          handleRealtimeRandomizerChange
        )
        .subscribe((status) => {
          dbChannelLive = status === 'SUBSCRIBED';
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            updateRandomizerLiveStatus('reconnecting');
          } else if (status === 'CLOSED') {
            updateRandomizerLiveStatus('offline');
          } else {
            updateRandomizerLiveStatus('connecting');
          }
        });

      broadcastChannel = supabase
        .channel(RANDOMIZER_BROADCAST_TOPIC, {
          config: {
            broadcast: { self: false, ack: false },
          },
        })
        .on('broadcast', { event: 'randomizer_sync' }, handleBroadcastRandomizerSignal)
        .subscribe((status) => {
          broadcastChannelLive = status === 'SUBSCRIBED';
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            updateRandomizerLiveStatus('reconnecting');
          } else if (status === 'CLOSED') {
            updateRandomizerLiveStatus('offline');
          } else {
            updateRandomizerLiveStatus('connecting');
          }
        });

      broadcastChannelRef.current = broadcastChannel;
    };

    const joinTimer = window.setTimeout(() => {
      void initRealtimeChannels();
    }, STRICT_MODE_JOIN_DELAY_MS);

    const checkRandomizerHead = async () => {
      if (
        !isMountedRef.current ||
        cancelled ||
        document.hidden ||
        dbChannelLive ||
        broadcastChannelLive ||
        headCheckInflightRef.current
      ) {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      headCheckInflightRef.current = true;
      try {
        const { data, error } = await supabase
          .from('riwayat_randomizer')
          .select(RANDOMIZER_HEAD_COLUMNS)
          .order('created_at', { ascending: false })
          .limit(5);

        if (!isMountedRef.current || cancelled || error || !Array.isArray(data)) return;

        const remoteSig = buildRandomizerHeadSig(data);
        const localSig = buildRandomizerHeadSig(latestSnapshotRef.current.randomizerHistory);

        if (remoteSig !== localSig) {
          await refreshRandomizerData({ emitDiff: true });
        }
      } catch {
        // Abaikan gangguan jaringan sementara
      } finally {
        headCheckInflightRef.current = false;
      }
    };

    const headIntervalId = window.setInterval(checkRandomizerHead, RANDOMIZER_HEAD_CHECK_MS);

    const handleNetworkOnline = () => {
      if (!isMountedRef.current || cancelled) return;
      setRandomizerRealtimeStatus('reconnecting');
      debouncedRandomizerRefresh({ emitDiff: true });
    };

    const handleNetworkOffline = () => {
      if (!isMountedRef.current || cancelled) return;
      setRandomizerRealtimeStatus('offline');
    };

    const handleForegroundSync = () => {
      if (!isMountedRef.current || cancelled || document.hidden) return;
      const now = Date.now();
      if (now - lastVisibilitySyncRef.current < VISIBILITY_SYNC_COOLDOWN_MS) return;
      lastVisibilitySyncRef.current = now;
      debouncedRandomizerRefresh({ emitDiff: true });
    };

    window.addEventListener('online', handleNetworkOnline);
    window.addEventListener('offline', handleNetworkOffline);
    window.addEventListener('focus', handleForegroundSync, { passive: true });
    document.addEventListener('visibilitychange', handleForegroundSync, { passive: true });

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      window.clearInterval(headIntervalId);
      debouncedRandomizerRefresh.cancel();
      window.removeEventListener('online', handleNetworkOnline);
      window.removeEventListener('offline', handleNetworkOffline);
      window.removeEventListener('focus', handleForegroundSync);
      document.removeEventListener('visibilitychange', handleForegroundSync);
      if (broadcastChannelRef.current === broadcastChannel) {
        broadcastChannelRef.current = null;
      }
      if (randomizerDbChannel) supabase.removeChannel(randomizerDbChannel);
      if (broadcastChannel) supabase.removeChannel(broadcastChannel);
    };
  }, [authReady, isLoggedIn, effectiveUserId, applyRandomizerEventToState, refreshRandomizerData]);

  // Efek 2: Sinkronisasi data global, channel akademik/profil, event bus & lintas tab
  useEffect(() => {
    if (!authReady) return undefined;

    if (!isLoggedIn) {
      const maskedMemoryRand = sanitizeRandomizerForViewer(
        latestSnapshotRef.current.randomizerHistory,
        true
      );
      latestSnapshotRef.current = {
        ...latestSnapshotRef.current,
        mahasiswaList: [],
        mahasiswaMap: {},
        randomizerHistory: maskedMemoryRand,
      };
      setRandomizerHistory(maskedMemoryRand);
      removeStorageKey(FORUM_CACHE_KEY);
      removeStorageKey(FORUM_PAGE_CACHE_KEY);
      removeStorageKey(HOT_FORUM_CACHE_KEY);
      removeStorageKey(LEGACY_HOT_FORUM_CACHE_KEY);
      const existingCache = readGlobalCache(false);
      if (existingCache) {
        const maskedCachedRand = sanitizeRandomizerForViewer(
          existingCache.randomizerHistory,
          true
        );
        writeSecureStorageJson(GLOBAL_CACHE_KEY, {
          ...existingCache,
          mahasiswaList: [],
          randomizerHistory: maskedCachedRand,
        });
        writeStandaloneRandomizerCache(maskedCachedRand, true);
      } else {
        writeStandaloneRandomizerCache(maskedMemoryRand, true);
      }
    }

    refreshGlobalData();

    const debouncedRefresh = createDebouncedFn(() => {
      refreshGlobalData();
    }, 350);

    const debouncedTugasRefresh = createDebouncedFn(() => {
      refreshTugasData();
    }, 300);

    let cancelled = false;
    let globalChannel = null;
    const joinTimer = isSupabaseConfigured
      ? window.setTimeout(() => {
          if (cancelled || !isMountedRef.current) return;
          const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

          globalChannel = supabase
            .channel(`portal-global-sync-${isLoggedIn ? 'auth' : 'guest'}-${uid}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'pengaturan' },
              debouncedRefresh
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'matkul' },
              debouncedRefresh
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'tugas_kuliah' },
              debouncedTugasRefresh
            );

          if (isLoggedIn) {
            globalChannel.on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'mahasiswa' },
              debouncedRefresh
            );

            if (effectiveUserId) {
              globalChannel.on(
                'postgres_changes',
                {
                  event: '*',
                  schema: 'public',
                  table: 'tugas_mahasiswa',
                  filter: `user_id=eq.${effectiveUserId}`,
                },
                debouncedTugasRefresh
              );
            }
          }

          globalChannel.subscribe();
        }, STRICT_MODE_JOIN_DELAY_MS)
      : null;

    const { doneMapKey, legacyDoneIdsKey } = getScopedDoneKeys(effectiveEmail);

    const handleTaskStatusChanged = () => {
      setLocalDoneState({
        email: effectiveEmail,
        ids: Array.from(collectLocalCompletedIds(effectiveEmail)),
      });
      debouncedTugasRefresh();
    };

    const handleProfileEvent = (detail) => {
      if (detail && typeof detail === 'object') {
        patchLocalProfile(detail);
      }
      debouncedRefresh();
    };

    const handlePullRefresh = () => {
      debouncedRefresh();
    };

    const unsubProfile = onPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED, handleProfileEvent);
    const unsubAnggota = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, debouncedRefresh);
    const unsubFitur = onPortalEvent(PORTAL_EVENTS.FITUR_UPDATED, debouncedRefresh);
    const unsubPengumuman = onPortalEvent(PORTAL_EVENTS.PENGUMUMAN_UPDATED, debouncedRefresh);
    const unsubKalender = onPortalEvent(PORTAL_EVENTS.KALENDER_UPDATED, debouncedRefresh);
    const unsubTugas = onPortalEvent(PORTAL_EVENTS.TUGAS_UPDATED, handleTaskStatusChanged);
    const unsubAkademik = onPortalEvent(
      PORTAL_EVENTS.AKADEMIK_UPDATED || 'sifp013-akademik-updated',
      debouncedRefresh
    );

    const handleStorageSync = (e) => {
      if (e.key === GLOBAL_CACHE_KEY && e.newValue) {
        const synced = readGlobalCache(isLoggedIn);
        if (synced) {
          const prevRandomizer = latestSnapshotRef.current.randomizerHistory || [];
          const syncedRandomizer = sanitizeRandomizerForViewer(
            synced.randomizerHistory || [],
            !isLoggedIn
          );
          const randDiff = detectRandomizerListDiff(prevRandomizer, syncedRandomizer);

          const syncedMap = isLoggedIn ? buildMahasiswaMap(synced.mahasiswaList) : {};
          latestSnapshotRef.current = {
            daftarSemester: synced.daftarSemester,
            aktifSmt: synced.aktifSmt,
            semesterConfig: synced.semesterConfig,
            kalenderAkademik: synced.kalenderAkademik,
            matkulList: synced.matkulList,
            mahasiswaList: synced.mahasiswaList,
            mahasiswaMap: syncedMap,
            tugasList: synced.tugasList,
            randomizerHistory: syncedRandomizer,
            fiturKelas: synced.fiturKelas,
          };
          setSemesterConfig(synced.semesterConfig);
          setKalenderAkademik(synced.kalenderAkademik);
          setDaftarSemester(synced.daftarSemester);
          setAktifSmt(synced.aktifSmt);
          setMatkulList(synced.matkulList);
          setMahasiswaList(synced.mahasiswaList);
          setMahasiswaMap(syncedMap);
          setTugasList(synced.tugasList);
          setRandomizerHistory(syncedRandomizer);
          setFiturKelas(synced.fiturKelas);

          if (randDiff) {
            emitPortalEvent(PORTAL_EVENTS.RANDOMIZER_UPDATED, {
              ...randDiff,
              source: 'storage',
              ts: Date.now(),
            });
          }
        }
      } else if (e.key === RANDOMIZER_CACHE_KEY && e.newValue) {
        const syncedRandomizer = readStandaloneRandomizerCache(!isLoggedIn);
        const prevRandomizer = latestSnapshotRef.current.randomizerHistory || [];
        const randDiff = detectRandomizerListDiff(prevRandomizer, syncedRandomizer);
        const nextSnap = {
          ...latestSnapshotRef.current,
          randomizerHistory: syncedRandomizer,
        };
        latestSnapshotRef.current = nextSnap;
        setRandomizerHistory(syncedRandomizer);
        if (randDiff) {
          emitPortalEvent(PORTAL_EVENTS.RANDOMIZER_UPDATED, {
            ...randDiff,
            source: 'storage',
            ts: Date.now(),
          });
        }
      } else if (
        e.key === COMPLETED_TASKS_KEY ||
        e.key === doneMapKey ||
        e.key === legacyDoneIdsKey
      ) {
        setLocalDoneState({
          email: effectiveEmail,
          ids: Array.from(collectLocalCompletedIds(effectiveEmail)),
        });
        debouncedTugasRefresh();
      } else if (e.key === TUGAS_CACHE_KEY && e.newValue) {
        const tugasCache = readSecureStorageJson(TUGAS_CACHE_KEY, null);
        if (tugasCache && Array.isArray(tugasCache.tugasList)) {
          setTugasList(normalizeTugasList(tugasCache.tugasList));
        }
      }
    };

    window.addEventListener('storage', handleStorageSync);
    window.addEventListener('online', debouncedRefresh);
    window.addEventListener('tugas-status-changed', handleTaskStatusChanged);
    window.addEventListener('sifp013-pull-refresh', handlePullRefresh);

    return () => {
      cancelled = true;
      if (joinTimer) window.clearTimeout(joinTimer);
      debouncedRefresh.cancel();
      debouncedTugasRefresh.cancel();
      unsubProfile();
      unsubAnggota();
      unsubFitur();
      unsubPengumuman();
      unsubKalender();
      unsubTugas();
      unsubAkademik();
      window.removeEventListener('storage', handleStorageSync);
      window.removeEventListener('online', debouncedRefresh);
      window.removeEventListener('tugas-status-changed', handleTaskStatusChanged);
      window.removeEventListener('sifp013-pull-refresh', handlePullRefresh);
      if (globalChannel) supabase.removeChannel(globalChannel);
    };
  }, [
    authReady,
    isLoggedIn,
    effectiveEmail,
    effectiveUserId,
    patchLocalProfile,
    refreshGlobalData,
    refreshTugasData,
  ]);

  const visibleMahasiswaList = isLoggedIn ? mahasiswaList : EMPTY_ARRAY;
  const visibleMahasiswaMap = isLoggedIn ? mahasiswaMap : EMPTY_MAP;

  const doneTugasIds = useMemo(() => {
    if (!isLoggedIn) return EMPTY_ARRAY;
    const baseLocal =
      localDoneState.email === effectiveEmail
        ? localDoneState.ids
        : Array.from(collectLocalCompletedIds(effectiveEmail));
    const merged = new Set(baseLocal);
    for (let i = 0; i < dbDoneTugasIds.length; i += 1) {
      merged.add(String(dbDoneTugasIds[i]));
    }
    return Array.from(merged);
  }, [isLoggedIn, effectiveEmail, localDoneState, dbDoneTugasIds]);

  const { activeTugasList, urgentTugasCount } = useMemo(() => {
    const doneSet = new Set(doneTugasIds);
    const active = [];
    let urgent = 0;

    for (let i = 0; i < tugasList.length; i += 1) {
      const t = tugasList[i];
      if (!t) continue;

      if (t.semester !== null && aktifSmt && Number(t.semester) !== Number(aktifSmt)) {
        continue;
      }

      if (doneSet.has(t.id) || doneSet.has(t.rawId)) {
        continue;
      }

      let deadlineMs = Number.POSITIVE_INFINITY;
      if (t.deadline) {
        const parsed = new Date(t.deadline).getTime();
        if (!Number.isNaN(parsed)) {
          if (parsed <= nowMs) continue;
          deadlineMs = parsed;
          if (parsed - nowMs <= DAY_MS) {
            urgent += 1;
          }
        }
      }

      active.push({ task: t, sortTs: deadlineMs });
    }

    active.sort((a, b) => a.sortTs - b.sortTs);

    return {
      activeTugasList: active.map((entry) => entry.task),
      urgentTugasCount: urgent,
    };
  }, [tugasList, aktifSmt, doneTugasIds, nowMs]);

  // Evaluasi real-time Mode Libur Semester, Time-Bounded Notice & Kalender Akademik (WIB)
  const semesterLifecycle = useMemo(
    () => evaluateSemesterLifecycle(semesterConfig, aktifSmt, nowMs),
    [semesterConfig, aktifSmt, nowMs]
  );

  const activeNotices = useMemo(
    () => getActiveTimeBoundedNotices(kalenderAkademik, nowMs),
    [kalenderAkademik, nowMs]
  );

  const academicMilestones = useMemo(
    () => getUpcomingAcademicMilestones(kalenderAkademik, aktifSmt, nowMs),
    [kalenderAkademik, aktifSmt, nowMs]
  );

  const isFiturAktif = useCallback(
    (kode) => evaluateFeatureFlag(fiturKelas, kode),
    [fiturKelas]
  );

  // Ringkasan kesehatan sistem teredaksi untuk Dashboard Kesehatan Sistem V2.0 Alpha
  const systemHealth = useMemo(() => {
    const base = readClientHealthSummary();
    return {
      ...base,
      supabaseConfigured: isSupabaseConfigured,
      realtimeStatus: randomizerRealtimeStatus,
      globalLoading,
      checkedAt: nowMs,
    };
  }, [randomizerRealtimeStatus, globalLoading, nowMs]);

  // Pre-fetch bundle JS sekaligus data Supabase saat hover / touch (divalidasi allowlist, login & RBAC)
  const prefetchTab = useCallback(
    async (tabId) => {
      const safeRoute = resolvePortalRouteId(tabId);
      if (!safeRoute) return;

      if (safeRoute === 'forum' && (!authReady || !isLoggedIn)) {
        return;
      }

      const access = evaluateRouteAccess(safeRoute, {
        authReady,
        isGuest: !isLoggedIn,
        isSuperAdmin: effectiveIsAdmin,
        hasAdminAccess: effectiveHasAdminAccess,
        adminAccessLoading,
        isFiturAktif,
      });

      if (!access.allowed) return;

      if (typeof uiHandlersRef.current?.prefetchChunk === 'function') {
        uiHandlersRef.current.prefetchChunk(safeRoute);
      }

      if (!isSupabaseConfigured) return;
      if (prefetchInflightRef.current.has(safeRoute)) return;

      const now = Date.now();
      if (now - (prefetchTimestampsRef.current[safeRoute] || 0) < PREFETCH_COOLDOWN_MS) return;

      const snap = latestSnapshotRef.current;
      prefetchInflightRef.current.add(safeRoute);

      try {
        if (safeRoute === 'tugas') {
          const { data: tugasRes, error: tugasErr } = await supabase
            .from('tugas_kuliah')
            .select(TUGAS_SELECT_COLUMNS)
            .order('deadline', { ascending: true });

          if (!tugasErr && Array.isArray(tugasRes)) {
            prefetchTimestampsRef.current[safeRoute] = Date.now();
            const existing = readSecureStorageJson(TUGAS_CACHE_KEY, {});
            writeSecureStorageJson(TUGAS_CACHE_KEY, {
              ...(existing && typeof existing === 'object' && !Array.isArray(existing)
                ? existing
                : {}),
              daftarSemester: snap.daftarSemester,
              aktifSmt: snap.aktifSmt,
              tugasList: tugasRes,
            });
          }
        } else if (safeRoute === 'randomizer' && snap.fiturKelas?.modul_randomizer !== false) {
          const { data: randRes, error: randErr } = await supabase
            .from('riwayat_randomizer')
            .select(RANDOMIZER_SELECT_COLUMNS)
            .order('created_at', { ascending: false })
            .limit(MAX_RANDOMIZER_HISTORY);

          if (!randErr && Array.isArray(randRes)) {
            prefetchTimestampsRef.current[safeRoute] = Date.now();
            const isGuestViewer = !isLoggedInRef.current;
            const normalized = sanitizeRandomizerForViewer(randRes, isGuestViewer);
            writeStandaloneRandomizerCache(normalized, isGuestViewer);
            if (isMountedRef.current) {
              const nextSnap = {
                ...latestSnapshotRef.current,
                randomizerHistory: normalized,
              };
              latestSnapshotRef.current = nextSnap;
              hasLoadedRandomizerRef.current = true;
              setRandomizerHistory(normalized);
            }
          }
        } else if (
          safeRoute === 'forum' &&
          isLoggedIn &&
          snap.fiturKelas?.modul_forum !== false
        ) {
          const [{ data: threadRes, error: threadErr }, { data: commentRes, error: commentErr }] =
            await Promise.all([
              supabase
                .from('forum_threads')
                .select(
                  'id, author_email, author_name, kategori, semester, matkul, judul, konten, upvotes, reactions, is_pinned, is_locked, solution_comment_id, link_lampiran, created_at, is_anonymous, is_mention_only, mentioned_emails'
                )
                .order('created_at', { ascending: false })
                .limit(120),
              supabase
                .from('forum_comments')
                .select(
                  'id, thread_id, parent_id, author_email, author_name, konten, is_solution, agrees, created_at, is_anonymous'
                )
                .order('created_at', { ascending: true })
                .limit(350),
            ]);

          if (
            !threadErr &&
            !commentErr &&
            Array.isArray(threadRes) &&
            Array.isArray(commentRes)
          ) {
            prefetchTimestampsRef.current[safeRoute] = Date.now();
            const safeThreads = threadRes
              .map(sanitizePrefetchedForumThread)
              .filter(Boolean);
            const safeComments = commentRes
              .map(sanitizePrefetchedForumComment)
              .filter(Boolean);

            writeSecureStorageJson(FORUM_PAGE_CACHE_KEY, {
              threads: safeThreads,
              comments: safeComments,
              matkulList: snap.matkulList,
              mahasiswaMap: snap.mahasiswaMap,
              daftarSemester: snap.daftarSemester,
              aktifSmt: snap.aktifSmt,
              cachedAt: Date.now(),
            });
          }
        } else {
          prefetchTimestampsRef.current[safeRoute] = Date.now();
        }
      } catch {
        // Abaikan jika offline atau gagal pre-fetch
      } finally {
        prefetchInflightRef.current.delete(safeRoute);
      }
    },
    [
      authReady,
      isLoggedIn,
      effectiveIsAdmin,
      effectiveHasAdminAccess,
      adminAccessLoading,
      isFiturAktif,
    ]
  );

  const { setActiveTab, navigateToRoute, showConfirm, showAlert, showModal } = uiHandlers;
  const resolvedNavigate = navigateToRoute || setActiveTab;

  const contextValue = useMemo(
    () => ({
      authReady,
      isAuthenticated: isLoggedIn,
      isAdmin: effectiveIsAdmin,
      hasAdminAccess: effectiveHasAdminAccess,
      userEmail: effectiveEmail || null,
      userId: effectiveUserId,
      daftarSemester,
      aktifSmt,
      semesterConfig,
      semesterLifecycle,
      kalenderAkademik,
      activeNotices,
      academicMilestones,
      matkulList,
      mahasiswaList: visibleMahasiswaList,
      mahasiswaMap: visibleMahasiswaMap,
      tugasList,
      activeTugasList,
      urgentTugasCount,
      doneTugasIds,
      randomizerHistory,
      randomizerRealtimeStatus,
      fiturKelas,
      isFiturAktif,
      systemHealth,
      globalLoading,
      patchLocalProfile,
      refreshGlobalData,
      refreshTugasData,
      refreshRandomizerData,
      syncLocalRandomizerMutation,
      prefetchTab,
      navigateToRoute: resolvedNavigate,
      setActiveTab,
      showConfirm,
      showAlert,
      showModal,
    }),
    [
      authReady,
      isLoggedIn,
      effectiveIsAdmin,
      effectiveHasAdminAccess,
      effectiveEmail,
      effectiveUserId,
      daftarSemester,
      aktifSmt,
      semesterConfig,
      semesterLifecycle,
      kalenderAkademik,
      activeNotices,
      academicMilestones,
      matkulList,
      visibleMahasiswaList,
      visibleMahasiswaMap,
      tugasList,
      activeTugasList,
      urgentTugasCount,
      doneTugasIds,
      randomizerHistory,
      randomizerRealtimeStatus,
      fiturKelas,
      isFiturAktif,
      systemHealth,
      globalLoading,
      patchLocalProfile,
      refreshGlobalData,
      refreshTugasData,
      refreshRandomizerData,
      syncLocalRandomizerMutation,
      prefetchTab,
      resolvedNavigate,
      setActiveTab,
      showConfirm,
      showAlert,
      showModal,
    ]
  );

  return <PortalContext.Provider value={contextValue}>{children}</PortalContext.Provider>;
}

// oxlint-disable-next-line react/only-export-components
export function usePortalData() {
  return useContext(PortalContext);
}