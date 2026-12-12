import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  PORTAL_EVENTS,
  emitPortalEvent,
  normalizeEmail,
  onPortalEvent,
  sanitizePlainText,
} from './portalUtils';

const RECENT_DISPATCH_MAP = new Map();
const INFLIGHT_DISPATCH_MAP = new Map();
const DEDUPE_COOLDOWN_MS = 15000;
const BROADCAST_TRIGGER_WINDOW_MS = 30000;
const MAX_DEDUPE_ENTRIES = 60;
const SESSION_DEDUPE_KEY = 'sifp013_notif_recent_sigs_v1';
const MHS_CACHE_TTL_MS = 60000;
const MAX_RECIPIENTS_PER_BATCH = 100;

const ALLOWED_CATEGORIES = new Set([
  'forum',
  'tugas',
  'jadwal',
  'kegiatan',
  'kelompok',
  'pengumuman',
]);

const ALLOWED_TYPES = new Set([
  'info',
  'update',
  'event',
  'deadline',
  'reply',
  'mention',
  'solution',
  'kelompok',
  'warning',
]);

const ALLOWED_TARGET_TABS = new Set([
  'beranda',
  'forum',
  'jadwal',
  'kegiatan',
  'tugas',
  'matkul',
  'anggota',
  'randomizer',
  'profil',
  'pengumuman',
]);

const TRIGGER_MANAGED_CATEGORIES = new Set(['jadwal', 'tugas', 'kegiatan']);
const EMAIL_PATTERN = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

let cachedMhsDirectory = null;
let cachedMhsIndexMap = null;
let cachedMhsFetchedAt = 0;
let inflightMhsPromise = null;
let cacheInvalidationBound = false;

function hashSignature(rawInput) {
  const str = String(rawInput || '');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function pruneRecentDispatchMap(now) {
  if (RECENT_DISPATCH_MAP.size <= MAX_DEDUPE_ENTRIES) return;
  for (const [key, ts] of RECENT_DISPATCH_MAP.entries()) {
    if (now - ts >= DEDUPE_COOLDOWN_MS) {
      RECENT_DISPATCH_MAP.delete(key);
    }
  }
  while (RECENT_DISPATCH_MAP.size > MAX_DEDUPE_ENTRIES) {
    const oldestKey = RECENT_DISPATCH_MAP.keys().next().value;
    if (oldestKey === undefined) break;
    RECENT_DISPATCH_MAP.delete(oldestKey);
  }
}

function isDuplicateInSession(hashedSig, now) {
  if (typeof sessionStorage === 'undefined') return false;
  try {
    const raw = JSON.parse(sessionStorage.getItem(SESSION_DEDUPE_KEY) || '{}');
    const activeEntries = [];
    let isDup = false;

    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [sig, ts] of Object.entries(raw)) {
        if (typeof ts === 'number' && now - ts < DEDUPE_COOLDOWN_MS) {
          activeEntries.push([sig, ts]);
          if (sig === hashedSig) isDup = true;
        }
      }
    }

    if (!isDup) {
      activeEntries.push([hashedSig, now]);
    }

    activeEntries.sort((a, b) => b[1] - a[1]);
    const capped = Object.fromEntries(activeEntries.slice(0, MAX_DEDUPE_ENTRIES));
    sessionStorage.setItem(SESSION_DEDUPE_KEY, JSON.stringify(capped));
    return isDup;
  } catch {
    return false;
  }
}

function isDuplicateDispatch(rawSignature) {
  const now = Date.now();
  const hashedSig = hashSignature(rawSignature);
  const lastSent = RECENT_DISPATCH_MAP.get(hashedSig);
  if (lastSent && now - lastSent < DEDUPE_COOLDOWN_MS) {
    return true;
  }
  if (isDuplicateInSession(hashedSig, now)) {
    RECENT_DISPATCH_MAP.set(hashedSig, now);
    pruneRecentDispatchMap(now);
    return true;
  }

  RECENT_DISPATCH_MAP.set(hashedSig, now);
  pruneRecentDispatchMap(now);
  return false;
}

function resolveSafeTargetTab(rawTab, fallbackCategory) {
  const candidate = sanitizePlainText(rawTab || '', {
    maxLen: 32,
    preserveNewlines: false,
  }).toLowerCase();
  if (ALLOWED_TARGET_TABS.has(candidate)) return candidate;

  const fallback = sanitizePlainText(fallbackCategory || '', {
    maxLen: 32,
    preserveNewlines: false,
  }).toLowerCase();
  if (ALLOWED_TARGET_TABS.has(fallback)) return fallback;

  return 'beranda';
}

function notifyLocalListeners(category, targetTab) {
  emitPortalEvent(PORTAL_EVENTS.NOTIFICATIONS_UPDATED, {
    category,
    targetTab,
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('sifp013-notifications-updated'));
  }
}

export function normalizeMentionHandle(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_.-]+/g, '');
}

export function extractMentionHandles(rawText) {
  if (!rawText) return [];
  const regex = /(?:^|[\s([{"'>])@([a-zA-Z0-9._-]{2,30})/g;
  const handles = new Set();
  let match;

  while ((match = regex.exec(rawText)) !== null) {
    const cleaned = match[1].replace(/[.,!?;:]+$/, '');
    const normalized = normalizeMentionHandle(cleaned);
    if (normalized) {
      handles.add(normalized);
    }
  }

  return Array.from(handles);
}

function buildMahasiswaHandleIndex(mhsList) {
  const index = new Map();
  if (!Array.isArray(mhsList)) return index;

  for (let i = 0; i < mhsList.length; i += 1) {
    const m = mhsList[i];
    if (!m || typeof m !== 'object') continue;
    const email = normalizeEmail(m.email);
    if (!email) continue;

    const candidates = [
      normalizeMentionHandle(m.nickname),
      normalizeMentionHandle(m.username),
      normalizeMentionHandle(m.nama),
      normalizeMentionHandle((m.nama || '').split(/\s+/)[0]),
      normalizeMentionHandle(email.split('@')[0]),
    ];

    for (let j = 0; j < candidates.length; j += 1) {
      const key = candidates[j];
      if (key && !index.has(key)) {
        index.set(key, m);
      }
    }
  }
  return index;
}

export function resolveMentionedMembers(rawText, mhsList = []) {
  const handles = extractMentionHandles(rawText);
  if (handles.length === 0 || !Array.isArray(mhsList) || mhsList.length === 0) {
    return [];
  }

  const indexMap =
    mhsList === cachedMhsDirectory && cachedMhsIndexMap
      ? cachedMhsIndexMap
      : buildMahasiswaHandleIndex(mhsList);

  const resolved = [];
  const seenEmails = new Set();

  for (let i = 0; i < handles.length; i += 1) {
    const matchedMhs = indexMap.get(handles[i]);
    const recipientEmail = normalizeEmail(matchedMhs?.email);
    if (recipientEmail && !seenEmails.has(recipientEmail)) {
      seenEmails.add(recipientEmail);
      resolved.push(matchedMhs);
    }
  }

  return resolved;
}

function sanitizeNotificationSnippet(rawText, maxLen = 140) {
  if (!rawText) return '';
  const stripped = String(rawText)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  return sanitizePlainText(stripped, { maxLen, preserveNewlines: false });
}

function formatDeadlineDetail(deadlineInput) {
  if (!deadlineInput) return '';
  const d = deadlineInput instanceof Date ? deadlineInput : new Date(deadlineInput);
  if (Number.isNaN(d.getTime())) return '';
  return `Tenggat: ${d.toLocaleDateString('id-ID', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

export function invalidateMahasiswaDirectoryCache() {
  cachedMhsDirectory = null;
  cachedMhsIndexMap = null;
  cachedMhsFetchedAt = 0;
}

function ensureDirectoryCacheInvalidationListeners() {
  if (cacheInvalidationBound || typeof window === 'undefined') return;
  cacheInvalidationBound = true;
  onPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED, invalidateMahasiswaDirectoryCache);
  onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, invalidateMahasiswaDirectoryCache);
  window.addEventListener('profil-updated', invalidateMahasiswaDirectoryCache);
  window.addEventListener('sifp013-roster-updated', invalidateMahasiswaDirectoryCache);
}

async function getVerifiedSenderEmail() {
  if (!isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase.auth.getUser();
    const verified = normalizeEmail(data?.user?.email);
    if (!error && verified && EMAIL_PATTERN.test(verified)) {
      return verified;
    }
    return null;
  } catch {
    return null;
  }
}

async function resolveMahasiswaDirectory(providedMap) {
  if (providedMap && typeof providedMap === 'object' && Object.keys(providedMap).length > 0) {
    return Object.values(providedMap);
  }

  if (!isSupabaseConfigured) {
    return [];
  }

  ensureDirectoryCacheInvalidationListeners();

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.user) {
      invalidateMahasiswaDirectoryCache();
      return [];
    }
  } catch {
    return [];
  }

  const now = Date.now();
  if (cachedMhsDirectory && now - cachedMhsFetchedAt < MHS_CACHE_TTL_MS) {
    return cachedMhsDirectory;
  }

  if (inflightMhsPromise) {
    return inflightMhsPromise;
  }

  inflightMhsPromise = supabase
    .from('mahasiswa')
    .select('email, nama, nickname, username, avatar_url')
    .then(({ data, error }) => {
      if (!error && Array.isArray(data)) {
        cachedMhsDirectory = data;
        cachedMhsIndexMap = buildMahasiswaHandleIndex(data);
        cachedMhsFetchedAt = Date.now();
        return data;
      }
      return cachedMhsDirectory || [];
    })
    .catch(() => cachedMhsDirectory || [])
    .finally(() => {
      inflightMhsPromise = null;
    });

  return inflightMhsPromise;
}

/**
 * Mencegah duplikasi notifikasi siaran jika database trigger (trg_notify_*)
 * dan client helper berjalan bersamaan dalam 30 detik terakhir.
 */
async function hasRecentBroadcastCollision(category, targetId, title) {
  if (!isSupabaseConfigured) return false;
  if (!targetId && !TRIGGER_MANAGED_CATEGORIES.has(category)) return false;

  try {
    const cutoffIso = new Date(Date.now() - BROADCAST_TRIGGER_WINDOW_MS).toISOString();
    let query = supabase
      .from('portal_notifications')
      .select('id, title, target_id')
      .eq('category', category)
      .ilike('recipient_email', 'all')
      .gte('created_at', cutoffIso)
      .limit(5);

    if (targetId) {
      query = query.eq('target_id', String(targetId));
    }

    const { data, error } = await query;
    if (error || !Array.isArray(data) || data.length === 0) return false;

    if (targetId) return true;

    const normalizedTitle = String(title || '').trim().toLowerCase();
    return data.some(
      (row) => String(row?.title || '').trim().toLowerCase() === normalizedTitle
    );
  } catch {
    return false;
  }
}

/**
 * Helper terpusat untuk mengirim notifikasi ke 1 pengguna, beberapa pengguna, atau 'all'.
 */
export async function sendPortalNotification({
  category = 'kegiatan',
  type = 'info',
  recipientEmails = 'all',
  senderEmail = null, // eslint-disable-line no-unused-vars
  senderName = 'Portal SIFP013',
  title,
  message = '',
  targetTab = null,
  targetId = null,
}) {
  if (!isSupabaseConfigured) return { sent: 0 };

  const cleanTitle = sanitizePlainText(title, { maxLen: 120, preserveNewlines: false });
  if (!cleanTitle) return { sent: 0 };

  const verifiedSender = await getVerifiedSenderEmail();
  if (!verifiedSender) {
    return { sent: 0, error: new Error('Sesi tidak terautentikasi.') };
  }

  const rawCategory = sanitizePlainText(category || 'kegiatan', {
    maxLen: 32,
    preserveNewlines: false,
  }).toLowerCase();
  const cleanCategory = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : 'kegiatan';

  const rawType = sanitizePlainText(type || 'info', {
    maxLen: 32,
    preserveNewlines: false,
  }).toLowerCase();
  const cleanType = ALLOWED_TYPES.has(rawType) ? rawType : 'info';

  const cleanSenderName =
    sanitizePlainText(senderName || 'Portal SIFP013', {
      maxLen: 60,
      preserveNewlines: false,
    }) || 'Portal SIFP013';
  const cleanMsg = sanitizeNotificationSnippet(message, 140);
  const resolvedTab = resolveSafeTargetTab(targetTab, cleanCategory);
  const cleanTargetId =
    targetId !== null && targetId !== undefined && String(targetId).trim()
      ? sanitizePlainText(String(targetId), { maxLen: 80, preserveNewlines: false })
      : null;

  let targets = [];
  if (recipientEmails === 'all') {
    targets = ['all'];
  } else if (Array.isArray(recipientEmails)) {
    targets = [
      ...new Set(
        recipientEmails
          .map((e) => normalizeEmail(e))
          .filter((e) => e && e !== verifiedSender && EMAIL_PATTERN.test(e))
      ),
    ].slice(0, MAX_RECIPIENTS_PER_BATCH);
  } else if (typeof recipientEmails === 'string' && recipientEmails.trim()) {
    const single = normalizeEmail(recipientEmails);
    if (single !== verifiedSender && EMAIL_PATTERN.test(single)) {
      targets = [single];
    }
  }

  if (targets.length === 0) return { sent: 0 };

  const rawSignature = `${cleanCategory}:${cleanType}:${cleanTitle}:${cleanTargetId || ''}:${targets.join(',')}`;
  const signatureHash = hashSignature(rawSignature);

  if (INFLIGHT_DISPATCH_MAP.has(signatureHash)) {
    return INFLIGHT_DISPATCH_MAP.get(signatureHash);
  }
  if (isDuplicateDispatch(rawSignature)) {
    return { sent: 0, deduplicated: true };
  }

  const dispatchPromise = (async () => {
    try {
      if (targets.length === 1 && targets[0] === 'all') {
        const alreadyExists = await hasRecentBroadcastCollision(
          cleanCategory,
          cleanTargetId,
          cleanTitle
        );
        if (alreadyExists) {
          return { sent: 0, deduplicated: true };
        }
      }

      const rows = targets.map((recipient) => ({
        category: cleanCategory,
        type: cleanType,
        recipient_email: recipient,
        sender_email: verifiedSender,
        sender_name: cleanSenderName,
        title: cleanTitle,
        message: cleanMsg || null,
        target_tab: resolvedTab,
        target_id: cleanTargetId,
      }));

      const { error } = await supabase.from('portal_notifications').insert(rows);
      if (error) return { sent: 0, error: new Error('Gagal mengirim notifikasi.') };

      notifyLocalListeners(cleanCategory, resolvedTab);
      return { sent: rows.length };
    } catch {
      return { sent: 0, error: new Error('Gagal mengirim notifikasi.') };
    } finally {
      INFLIGHT_DISPATCH_MAP.delete(signatureHash);
    }
  })();

  INFLIGHT_DISPATCH_MAP.set(signatureHash, dispatchPromise);
  return dispatchPromise;
}

/**
 * Notifikasi tugas baru atau pembaruan tenggat/detail tugas.
 */
export async function notifyTugasChange({
  matkul,
  judul,
  type = 'deadline',
  detail = '',
  targetId = null,
  senderEmail = null,
  senderName = 'Admin Kelas',
}) {
  const cleanMatkul = sanitizePlainText(matkul, { maxLen: 80, preserveNewlines: false });
  const cleanJudul = sanitizePlainText(judul, { maxLen: 100, preserveNewlines: false });
  if (!cleanMatkul || !cleanJudul) return { sent: 0 };

  let resolvedDetail = '';
  if (detail && typeof detail === 'object') {
    const deadlinePart = formatDeadlineDetail(detail.deadline);
    const notePart = sanitizeNotificationSnippet(detail.note, 90);
    resolvedDetail = [deadlinePart, notePart].filter(Boolean).join(' • ');
  } else if (typeof detail === 'string') {
    resolvedDetail = detail.trim();
  }

  return sendPortalNotification({
    category: 'tugas',
    type,
    recipientEmails: 'all',
    senderEmail,
    senderName,
    title: `${cleanMatkul} — ${cleanJudul}`,
    message: resolvedDetail,
    targetTab: 'tugas',
    targetId,
  });
}

/**
 * Notifikasi perubahan jadwal mendadak (kelas pengganti, pindah ruang, libur).
 */
export async function notifyJadwalChange({
  matkul,
  status = 'Perubahan Jadwal',
  detail = '',
  targetId = null,
  senderEmail = null,
  senderName = 'Admin Kelas',
}) {
  const cleanMatkul = sanitizePlainText(matkul, { maxLen: 80, preserveNewlines: false });
  const cleanStatus = sanitizePlainText(status || 'Perubahan Jadwal', {
    maxLen: 40,
    preserveNewlines: false,
  });
  if (!cleanMatkul) return { sent: 0 };

  return sendPortalNotification({
    category: 'jadwal',
    type: 'update',
    recipientEmails: 'all',
    senderEmail,
    senderName,
    title: `${cleanStatus}: ${cleanMatkul}`,
    message: typeof detail === 'string' ? detail.trim() : '',
    targetTab: 'jadwal',
    targetId,
  });
}

/**
 * Notifikasi agenda kegiatan, makrab, atau seminar kelas.
 */
export async function notifyKegiatanChange({
  nama,
  type = 'event',
  detail = '',
  targetId = null,
  senderEmail = null,
  senderName = 'Panitia Kegiatan',
}) {
  const cleanNama = sanitizePlainText(nama, { maxLen: 100, preserveNewlines: false });
  if (!cleanNama) return { sent: 0 };

  return sendPortalNotification({
    category: 'kegiatan',
    type,
    recipientEmails: 'all',
    senderEmail,
    senderName,
    title: cleanNama,
    message: typeof detail === 'string' ? detail.trim() : '',
    targetTab: 'kegiatan',
    targetId,
  });
}

/**
 * Notifikasi pembagian kelompok otomatis.
 */
export async function notifyKelompokChange({
  matkul,
  detail = '',
  targetId = null,
  senderEmail = null,
  senderName = 'Portal SIFP013',
}) {
  const cleanMatkul = sanitizePlainText(matkul, { maxLen: 80, preserveNewlines: false });
  if (!cleanMatkul) return { sent: 0 };

  return sendPortalNotification({
    category: 'kelompok',
    type: 'kelompok',
    recipientEmails: 'all',
    senderEmail,
    senderName,
    title: `Pembagian Kelompok — ${cleanMatkul}`,
    message: typeof detail === 'string' ? detail.trim() : '',
    targetTab: 'randomizer',
    targetId,
  });
}

/**
 * Pengumuman siaran dari Panel Pengelola.
 */
export async function notifyBroadcastAnnouncement({
  category = 'kegiatan',
  title,
  message = '',
  targetTab = null,
  senderEmail = null,
  senderName = 'Pengurus Kelas',
}) {
  return sendPortalNotification({
    category,
    type: 'event',
    recipientEmails: 'all',
    senderEmail,
    senderName,
    title,
    message,
    targetTab: targetTab || category,
  });
}

/**
 * Notifikasi forum: deteksi @mention, balasan ke pembuat thread, & tanda solusi resmi.
 */
export async function sendForumNotifications({
  senderEmail = null, // eslint-disable-line no-unused-vars
  senderName,
  thread,
  content,
  type = 'reply',
  targetEmail = null,
  mahasiswaMap = null,
}) {
  if (!isSupabaseConfigured || !thread?.id) return { sent: 0 };

  const verifiedSender = await getVerifiedSenderEmail();
  if (!verifiedSender) {
    return { sent: 0, error: new Error('Sesi tidak terautentikasi.') };
  }

  const threadIdStr = sanitizePlainText(String(thread.id), {
    maxLen: 80,
    preserveNewlines: false,
  });
  const threadTitle =
    sanitizePlainText(thread.judul || 'Diskusi Forum', {
      maxLen: 120,
      preserveNewlines: false,
    }) || 'Diskusi Forum';
  const cleanSenderName =
    sanitizePlainText(senderName || 'Mahasiswa', {
      maxLen: 60,
      preserveNewlines: false,
    }) || 'Mahasiswa';
  const cleanSnippet = sanitizeNotificationSnippet(content, 120);

  const safeMhsList = await resolveMahasiswaDirectory(mahasiswaMap);
  const rowsToInsert = [];
  const notifiedEmails = new Set([verifiedSender]);

  // 1. Notifikasi Solusi Resmi
  if (type === 'solution' && targetEmail) {
    const cleanTarget = normalizeEmail(targetEmail);
    if (cleanTarget && EMAIL_PATTERN.test(cleanTarget) && !notifiedEmails.has(cleanTarget)) {
      notifiedEmails.add(cleanTarget);
      rowsToInsert.push({
        category: 'forum',
        type: 'solution',
        recipient_email: cleanTarget,
        sender_email: verifiedSender,
        sender_name: cleanSenderName,
        title: threadTitle,
        message: cleanSnippet || null,
        target_tab: 'forum',
        target_id: threadIdStr,
      });
    }
  }

  // 2. Notifikasi balasan masuk ke pembuat thread
  const threadOwnerEmail = normalizeEmail(thread.author_email);
  if (
    type === 'reply' &&
    threadOwnerEmail &&
    EMAIL_PATTERN.test(threadOwnerEmail) &&
    !notifiedEmails.has(threadOwnerEmail)
  ) {
    notifiedEmails.add(threadOwnerEmail);
    rowsToInsert.push({
      category: 'forum',
      type: 'reply',
      recipient_email: threadOwnerEmail,
      sender_email: verifiedSender,
      sender_name: cleanSenderName,
      title: threadTitle,
      message: cleanSnippet || null,
      target_tab: 'forum',
      target_id: threadIdStr,
    });
  }

  // 3. Deteksi @mention valid di konten
  const mentionedMembers = resolveMentionedMembers(content, safeMhsList);
  for (let i = 0; i < mentionedMembers.length; i += 1) {
    if (rowsToInsert.length >= MAX_RECIPIENTS_PER_BATCH) break;
    const recipientEmail = normalizeEmail(mentionedMembers[i]?.email);
    if (
      recipientEmail &&
      EMAIL_PATTERN.test(recipientEmail) &&
      !notifiedEmails.has(recipientEmail)
    ) {
      notifiedEmails.add(recipientEmail);
      rowsToInsert.push({
        category: 'forum',
        type: 'mention',
        recipient_email: recipientEmail,
        sender_email: verifiedSender,
        sender_name: cleanSenderName,
        title: threadTitle,
        message: cleanSnippet || null,
        target_tab: 'forum',
        target_id: threadIdStr,
      });
    }
  }

  if (rowsToInsert.length === 0) return { sent: 0 };

  const rawSignature = `forum:${type}:${threadIdStr}:${verifiedSender}:${rowsToInsert
    .map((r) => `${r.type}:${r.recipient_email}`)
    .join(',')}:${cleanSnippet.slice(0, 40)}`;
  const signatureHash = hashSignature(rawSignature);

  if (INFLIGHT_DISPATCH_MAP.has(signatureHash)) {
    return INFLIGHT_DISPATCH_MAP.get(signatureHash);
  }
  if (isDuplicateDispatch(rawSignature)) {
    return { sent: 0, deduplicated: true };
  }

  const forumPromise = (async () => {
    try {
      const { error } = await supabase.from('portal_notifications').insert(rowsToInsert);
      if (error) return { sent: 0, error: new Error('Gagal mengirim notifikasi forum.') };

      notifyLocalListeners('forum', 'forum');
      return { sent: rowsToInsert.length };
    } catch {
      return { sent: 0, error: new Error('Gagal mengirim notifikasi forum.') };
    } finally {
      INFLIGHT_DISPATCH_MAP.delete(signatureHash);
    }
  })();

  INFLIGHT_DISPATCH_MAP.set(signatureHash, forumPromise);
  return forumPromise;
}