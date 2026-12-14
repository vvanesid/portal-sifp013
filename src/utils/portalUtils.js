const ENV_ADMIN_EMAIL = String(import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com')
  .trim()
  .toLowerCase();

const STORAGE_VAULT_KEY = 'sifp013_vault_seed_v1';
const SENSITIVE_CACHE_PREFIXES = ['sifp013_', 'tugas_kuliah_cache', 'tugas_done_'];
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const DEFAULT_PRODUCTION_ORIGINS = Object.freeze([
  'https://portal-sifp013.vercel.app',
]);
const DEV_LOCAL_ORIGINS = Object.freeze([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);
export const TRUSTED_AVATAR_CDN_HOSTS = Object.freeze(['i.ibb.co']);

export const MAX_RANDOMIZER_HISTORY = 20;
const MAX_RANDOMIZER_GROUPS = 50;
const MAX_RANDOMIZER_MEMBERS_PER_GROUP = 100;

export const PORTAL_EVENTS = {
  PENGUMUMAN_UPDATED: 'sifp013-pengumuman-updated',
  TUGAS_UPDATED: 'sifp013-tugas-updated',
  FITUR_UPDATED: 'sifp013-fitur-updated',
  JADWAL_UPDATED: 'sifp013-jadwal-updated',
  AKADEMIK_UPDATED: 'sifp013-akademik-updated',
  PROFILE_UPDATED: 'sifp013-profile-updated',
  NOTIFICATIONS_UPDATED: 'sifp013-notifications-updated',
  ROLES_UPDATED: 'sifp013-roles-updated',
  ANGGOTA_UPDATED: 'sifp013-anggota-updated',
  KEGIATAN_UPDATED: 'sifp013-kegiatan-updated',
  SEMINAR_UPDATED: 'sifp013-seminar-updated',
  POLLING_UPDATED: 'sifp013-polling-updated',
  RANDOMIZER_UPDATED: 'sifp013-randomizer-updated',
  FORUM_UPDATED: 'sifp013-forum-updated',
};

function isDevRuntime() {
  return Boolean(import.meta.env?.DEV);
}

/**
 * Menormalisasi origin secara ketat (exact origin tanpa wildcard, kredensial, atau path).
 */
export function normalizeTrustedOrigin(rawOrigin, { allowLocalHttp = isDevRuntime() } = {}) {
  const trimmed = String(rawOrigin || '').trim();
  if (!trimmed || trimmed.includes('*')) return '';
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname || parsed.username || parsed.password) return '';
    if (parsed.protocol === 'https:') {
      return parsed.origin.toLowerCase();
    }
    if (
      allowLocalHttp &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return parsed.origin.toLowerCase();
    }
    return '';
  } catch {
    return '';
  }
}

let cachedAllowedOrigins = null;

/**
 * Daftar exact-match origin resmi portal (sinkron dengan api/upload-avatar.js).
 */
export function getAllowedOrigins() {
  if (cachedAllowedOrigins) return cachedAllowedOrigins;

  const allowLocalHttp = isDevRuntime();
  const allowed = new Set();

  const rawEnvOrigins = String(import.meta.env?.VITE_ALLOWED_ORIGINS || '').trim();
  if (rawEnvOrigins) {
    rawEnvOrigins
      .split(',')
      .map((item) => normalizeTrustedOrigin(item, { allowLocalHttp }))
      .filter(Boolean)
      .forEach((origin) => allowed.add(origin));
  }

  if (allowed.size === 0) {
    DEFAULT_PRODUCTION_ORIGINS.forEach((origin) => {
      const normalized = normalizeTrustedOrigin(origin, { allowLocalHttp: false });
      if (normalized) allowed.add(normalized);
    });
  }

  if (allowLocalHttp) {
    DEV_LOCAL_ORIGINS.forEach((origin) => {
      const normalized = normalizeTrustedOrigin(origin, { allowLocalHttp: true });
      if (normalized) allowed.add(normalized);
    });
  }

  cachedAllowedOrigins = allowed;
  return cachedAllowedOrigins;
}

export function isTrustedOrigin(rawOrigin) {
  const normalized = normalizeTrustedOrigin(rawOrigin, { allowLocalHttp: isDevRuntime() });
  if (!normalized) return false;
  return getAllowedOrigins().has(normalized);
}

export function isCurrentOriginTrusted() {
  if (typeof window === 'undefined' || !window.location?.origin) return false;
  return isTrustedOrigin(window.location.origin);
}

/**
 * Memvalidasi path redirect internal agar kebal dari Open Redirect (//evil.com, https://..., \evil).
 */
export function sanitizeSafeRedirectPath(rawPath, fallback = '/') {
  const cleaned = stripControlChars(rawPath, false).trim();
  if (!cleaned) return fallback;
  if (!cleaned.startsWith('/') || cleaned.startsWith('//') || cleaned.includes('\\')) {
    return fallback;
  }
  if (/^\/[a-zA-Z][a-zA-Z\d+\-.]*:/.test(cleaned)) {
    return fallback;
  }
  return cleaned.slice(0, 256);
}

/**
 * Menghasilkan URL redirectTo yang terkunci ke origin resmi untuk alur Auth/PKCE Supabase.
 * Mengembalikan null bila halaman berjalan pada origin/subdomain tidak terdaftar.
 */
export function getSafeAuthRedirectUrl(relativePath = '/#reset-password') {
  if (typeof window === 'undefined' || !window.location?.origin) return null;
  const currentOrigin = normalizeTrustedOrigin(window.location.origin, {
    allowLocalHttp: isDevRuntime(),
  });
  if (!currentOrigin || !getAllowedOrigins().has(currentOrigin)) {
    return null;
  }
  const safePath = sanitizeSafeRedirectPath(relativePath, '/');
  return `${currentOrigin}${safePath}`;
}

/**
 * Listener window.postMessage yang memverifikasi event.origin === window.location.origin
 * serta kecocokan allowlist origin resmi secara ketat.
 */
export function onTrustedWindowMessage(handler) {
  if (typeof window === 'undefined' || typeof handler !== 'function') {
    return () => {};
  }
  const listener = (event) => {
    if (!event || typeof event.origin !== 'string') return;
    if (event.origin !== window.location.origin) return;
    if (!isTrustedOrigin(event.origin)) return;
    handler(event.data, event);
  };
  window.addEventListener('message', listener);
  return () => window.removeEventListener('message', listener);
}

function getTrustedAvatarHosts() {
  const hosts = new Set(TRUSTED_AVATAR_CDN_HOSTS);
  getAllowedOrigins().forEach((origin) => {
    try {
      const parsed = new URL(origin);
      if (parsed.hostname) hosts.add(parsed.hostname.toLowerCase());
    } catch {
      // Abaikan origin tidak valid
    }
  });
  return hosts;
}

function safeJsonParse(raw) {
  return JSON.parse(raw, (key, value) => (FORBIDDEN_JSON_KEYS.has(key) ? undefined : value));
}

export function emitPortalEvent(eventName, detail = null) {
  if (typeof window === 'undefined' || !eventName) return;
  window.dispatchEvent(new CustomEvent(eventName, { detail }));
}

export function onPortalEvent(eventName, handler) {
  if (typeof window === 'undefined' || !eventName || typeof handler !== 'function') {
    return () => {};
  }
  const listener = (e) => handler(e?.detail ?? null, e);
  window.addEventListener(eventName, listener);
  return () => window.removeEventListener(eventName, listener);
}

export function readStorageJson(key, fallback = null) {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = safeJsonParse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeStorageJson(key, value) {
  if (typeof window === 'undefined') return;
  try {
    if (value === null || value === undefined) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Abaikan jika kuota storage penuh atau mode privat
  }
}

export function removeStorageKey(key) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Abaikan error storage
  }
}

function getOrCreateVaultSeed() {
  if (typeof window === 'undefined') return 'sifp013-server-fallback';
  try {
    let seed = window.localStorage.getItem(STORAGE_VAULT_KEY);
    if (!seed || seed.length < 16) {
      const randomBytes = new Uint8Array(16);
      if (window.crypto?.getRandomValues) {
        window.crypto.getRandomValues(randomBytes);
      } else {
        for (let i = 0; i < randomBytes.length; i += 1) {
          randomBytes[i] = Math.floor(Math.random() * 256);
        }
      }
      seed = Array.from(randomBytes, (b) => b.toString(16).padStart(2, '0')).join('');
      window.localStorage.setItem(STORAGE_VAULT_KEY, seed);
    }
    return seed;
  } catch {
    return 'sifp013-private-session-seed';
  }
}

function xorEncodeUtf8(plainText, secretSeed) {
  const encoder = new TextEncoder();
  const dataBytes = encoder.encode(plainText);
  const keyBytes = encoder.encode(secretSeed);
  const out = new Uint8Array(dataBytes.length);

  for (let i = 0; i < dataBytes.length; i += 1) {
    out[i] = dataBytes[i] ^ keyBytes[i % keyBytes.length];
  }

  let binary = '';
  for (let i = 0; i < out.length; i += 1) {
    binary += String.fromCharCode(out[i]);
  }
  return btoa(binary);
}

function xorDecodeUtf8(cipherBase64, secretSeed) {
  const binary = atob(cipherBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  const keyBytes = new TextEncoder().encode(secretSeed);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[i] = bytes[i] ^ keyBytes[i % keyBytes.length];
  }

  return new TextDecoder().decode(out);
}

/**
 * Menyimpan data cache yang memuat PII (UU PDP) dalam format tersandi di localStorage.
 */
export function writeSecureStorageJson(key, value) {
  if (typeof window === 'undefined') return;
  if (value === null || value === undefined) {
    removeStorageKey(key);
    return;
  }
  try {
    const seed = getOrCreateVaultSeed();
    const serialized = JSON.stringify(value);
    const cipher = xorEncodeUtf8(serialized, seed);
    window.localStorage.setItem(key, JSON.stringify({ v: 1, enc: true, payload: cipher }));
  } catch {
    // Abaikan jika storage penuh
  }
}

/**
 * Membaca data cache tersandi (mendukung migrasi otomatis dari cache JSON lama).
 */
export function readSecureStorageJson(key, fallback = null) {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = safeJsonParse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;

    if (parsed.enc === true && typeof parsed.payload === 'string') {
      const seed = getOrCreateVaultSeed();
      const decodedJson = xorDecodeUtf8(parsed.payload, seed);
      return safeJsonParse(decodedJson) ?? fallback;
    }

    return parsed ?? fallback;
  } catch {
    removeStorageKey(key);
    return fallback;
  }
}

/**
 * Menghapus seluruh cache lokal portal saat sesi berakhir (logout).
 */
export function clearPortalSensitiveStorage() {
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && SENSITIVE_CACHE_PREFIXES.some((prefix) => k.startsWith(prefix))) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // Abaikan error storage
  }
}

export function readStorageJsonWithTTL(key, maxAgeMs, fallback = null) {
  const envelope = readStorageJson(key, null);
  if (!envelope || typeof envelope !== 'object' || !('ts' in envelope) || !('data' in envelope)) {
    return fallback;
  }
  if (Number.isFinite(maxAgeMs) && maxAgeMs > 0 && Date.now() - Number(envelope.ts) > maxAgeMs) {
    removeStorageKey(key);
    return fallback;
  }
  return envelope.data ?? fallback;
}

export function writeStorageJsonWithTTL(key, value) {
  if (value === null || value === undefined) {
    removeStorageKey(key);
    return;
  }
  writeStorageJson(key, { ts: Date.now(), data: value });
}

export function normalizeEmail(email) {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

function stripControlChars(str, preserveNewlines = false) {
  const raw = String(str ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '');
  if (preserveNewlines) {
    // eslint-disable-next-line no-control-regex
    return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  }
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001F\u007F]/g, '');
}

/**
 * Membersihkan input teks biasa dari karakter kontrol, tag HTML, dan skema skrip.
 */
export function sanitizePlainText(
  rawVal,
  { maxLen = 500, multiline, preserveNewlines } = {}
) {
  const allowNewlines = Boolean(multiline ?? preserveNewlines ?? false);
  const cleaned = stripControlChars(rawVal, allowNewlines)
    .replace(/[<>]/g, '')
    .replace(/\b(?:javascript|vbscript|data)\s*:/gi, '')
    .trim();
  return maxLen > 0 ? cleaned.slice(0, maxLen) : cleaned;
}

/**
 * Membersihkan string pencarian sebelum dipakai pada operator filter PostgREST/Supabase.
 */
export function sanitizeSearchQuery(rawQuery, maxLen = 80) {
  return stripControlChars(rawQuery, false)
    .replace(/[,()*\\;"'`<>]/g, ' ')
    .replace(/--+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Validasi dan normalisasi format NIM mahasiswa.
 */
export function sanitizeNim(rawNim) {
  return stripControlChars(rawNim, false)
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 24);
}

/**
 * Menyensor NIM sesuai prinsip minimisasi data UU PDP untuk tampilan publik/tamu.
 */
export function maskNim(nim) {
  const clean = String(nim || '').trim();
  if (!clean) return '';
  if (clean.length <= 6) return `${clean.slice(0, 2)}****`;
  return `${clean.slice(0, 4)}****${clean.slice(-4)}`;
}

/**
 * Menyensor alamat email untuk tampilan publik/non-admin.
 */
export function maskEmail(email) {
  const clean = normalizeEmail(email);
  const [local, domain] = clean.split('@');
  if (!local || !domain) return '';
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

/**
 * Escaping teks sesuai standar RFC 5545 (.ics) agar aman dari injeksi baris kalender.
 */
export function escapeIcsText(rawVal) {
  return stripControlChars(rawVal, true)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function isRestrictedHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    host === '::' ||
    host.startsWith('::ffff:') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.)/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true;
  if (/^(fc00:|fd00:|fe80:)/i.test(host)) return true;
  return false;
}

/**
 * Memastikan URL eksternal hanya memakai protokol http/https yang aman
 * serta bebas kredensial tertanam maupun host jaringan lokal.
 */
export function sanitizeHttpUrl(rawUrl, { autoProtocol = false } = {}) {
  let trimmed = stripControlChars(rawUrl, false).trim();
  if (!trimmed || trimmed.length > 2048) return null;

  if (
    autoProtocol &&
    !/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) &&
    /^[\w.-]+\.[a-zA-Z]{2,}/.test(trimmed)
  ) {
    trimmed = `https://${trimmed}`;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (isRestrictedHost(parsed.hostname)) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Memvalidasi URL avatar secara ketat: hanya menerima protokol HTTPS pada hostname
 * CDN terpercaya (i.ibb.co) atau domain resmi portal, serta URL blob: satu-origin.
 */
export function sanitizeAvatarUrl(rawUrl, { allowBlob = false } = {}) {
  const trimmed = stripControlChars(rawUrl, false).trim();
  if (!trimmed || trimmed.length > 2048) return '';

  if (allowBlob && trimmed.toLowerCase().startsWith('blob:')) {
    if (
      typeof window === 'undefined' ||
      !window.location?.origin ||
      window.location.origin === 'null'
    ) {
      return '';
    }
    try {
      const parsedBlob = new URL(trimmed);
      const expectedPrefix = `blob:${window.location.origin}/`;
      if (
        parsedBlob.protocol === 'blob:' &&
        parsedBlob.origin === window.location.origin &&
        trimmed.startsWith(expectedPrefix) &&
        trimmed.length <= 512
      ) {
        return parsedBlob.href;
      }
    } catch {
      return '';
    }
    return '';
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password || parsed.port) return '';

    const host = parsed.hostname.toLowerCase();
    if (isRestrictedHost(host)) return '';

    const trustedHosts = getTrustedAvatarHosts();
    if (!trustedHosts.has(host)) return '';

    return parsed.href;
  } catch {
    return '';
  }
}

export function isValidHttpUrl(rawUrl, options = {}) {
  return Boolean(sanitizeHttpUrl(rawUrl, options));
}

/**
 * Memvalidasi dan menormalisasi struktur array JSON kelompok pada public.riwayat_randomizer.
 * Melindungi klien dari payload korup, kelebihan ukuran, atau injeksi XSS.
 */
export function normalizeRandomizerGroups(rawGroups) {
  let source = rawGroups;
  if (typeof source === 'string' && source.trim().startsWith('[')) {
    try {
      source = safeJsonParse(source);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(source)) return [];

  const normalized = [];
  const limitGroups = Math.min(source.length, MAX_RANDOMIZER_GROUPS);

  for (let idx = 0; idx < limitGroups; idx += 1) {
    const grp = source[idx];
    if (!grp || typeof grp !== 'object' || Array.isArray(grp)) continue;

    const rawAnggota = Array.isArray(grp.anggota) ? grp.anggota : [];
    const parsedNomor = Number(grp.nomor);
    const nomor =
      Number.isInteger(parsedNomor) && parsedNomor > 0 && parsedNomor <= MAX_RANDOMIZER_GROUPS
        ? parsedNomor
        : normalized.length + 1;

    const namaKelompok =
      sanitizePlainText(grp.namaKelompok || `Kelompok ${nomor}`, {
        maxLen: 60,
        preserveNewlines: false,
      }) || `Kelompok ${nomor}`;

    const anggota = [];
    const limitMembers = Math.min(rawAnggota.length, MAX_RANDOMIZER_MEMBERS_PER_GROUP);
    for (let mIdx = 0; mIdx < limitMembers; mIdx += 1) {
      const member = rawAnggota[mIdx];
      if (!member || typeof member !== 'object' || Array.isArray(member)) continue;

      const nama = sanitizePlainText(member.nama || '', {
        maxLen: 140,
        preserveNewlines: false,
      });
      if (!nama) continue;

      const nim = sanitizePlainText(member.nim ?? '', {
        maxLen: 40,
        preserveNewlines: false,
      });
      const memberId =
        sanitizePlainText(String(member.id ?? nim ?? `${nomor}-${mIdx}`), {
          maxLen: 64,
          preserveNewlines: false,
        }) || `${nomor}-${mIdx}`;

      anggota.push({
        id: memberId,
        nama,
        nim,
        isLeader: Boolean(member.isLeader),
      });
    }

    normalized.push({
      nomor,
      namaKelompok,
      anggota,
    });
  }

  return normalized;
}

/**
 * Memvalidasi dan menormalisasi satu baris record dari public.riwayat_randomizer
 * (baik dari kueri SELECT, event Supabase Realtime, maupun cache lokal).
 */
export function normalizeRandomizerRecord(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;

  const id = sanitizePlainText(String(row.id ?? ''), {
    maxLen: 80,
    preserveNewlines: false,
  });
  if (!id) return null;

  const groups = normalizeRandomizerGroups(row.groups);
  const totalPeserta = groups.reduce((sum, g) => sum + g.anggota.length, 0);

  let createdAt = null;
  if (row.created_at) {
    const dt = new Date(row.created_at);
    if (!Number.isNaN(dt.getTime())) {
      createdAt = dt.toISOString();
    }
  }

  return {
    id,
    judul:
      sanitizePlainText(row.judul || 'Pembagian Kelompok', {
        maxLen: 120,
        preserveNewlines: false,
      }) || 'Pembagian Kelompok',
    jumlah_kelompok: groups.length,
    total_peserta: totalPeserta,
    audit_hash: sanitizePlainText(row.audit_hash || '', {
      maxLen: 24,
      preserveNewlines: false,
    }),
    groups,
    created_at: createdAt,
  };
}

/**
 * Menyusun payload INSERT/UPDATE bersih sesuai kolom fisik public.riwayat_randomizer (judul, groups).
 */
export function buildRandomizerPayload(rawJudul, rawGroups) {
  const cleanGroups = normalizeRandomizerGroups(rawGroups).filter((g) => g.anggota.length > 0);
  if (cleanGroups.length === 0) return null;

  const cleanJudul =
    sanitizePlainText(rawJudul || '', {
      maxLen: 120,
      preserveNewlines: false,
    }) || `Pembagian (${cleanGroups.length} Kelompok)`;

  return {
    judul: cleanJudul,
    groups: cleanGroups,
  };
}

/**
 * Menggabungkan record arsip baru/diperbarui dengan daftar eksisting secara terdeduplikasi (by id)
 * dan terurut terbaru di atas.
 */
export function mergeRandomizerHistoryList(
  prevList,
  incoming,
  maxItems = MAX_RANDOMIZER_HISTORY
) {
  const byId = new Map();

  if (Array.isArray(prevList)) {
    for (let i = 0; i < prevList.length; i += 1) {
      const clean = normalizeRandomizerRecord(prevList[i]);
      if (clean) byId.set(clean.id, clean);
    }
  }

  const incomingItems = Array.isArray(incoming) ? incoming : incoming ? [incoming] : [];
  for (let i = 0; i < incomingItems.length; i += 1) {
    const clean = normalizeRandomizerRecord(incomingItems[i]);
    if (clean) byId.set(clean.id, clean);
  }

  const merged = Array.from(byId.values()).sort((a, b) => {
    const tsA = a.created_at ? new Date(a.created_at).getTime() : 0;
    const tsB = b.created_at ? new Date(b.created_at).getTime() : 0;
    return (Number.isFinite(tsB) ? tsB : 0) - (Number.isFinite(tsA) ? tsA : 0);
  });

  return maxItems > 0 ? merged.slice(0, maxItems) : merged;
}

/**
 * Menghapus item arsip berdasarkan id secara aman tanpa mutasi array sumber.
 */
export function removeRandomizerHistoryItem(prevList, targetId) {
  const cleanTarget = String(targetId ?? '').trim();
  if (!Array.isArray(prevList) || !cleanTarget) return Array.isArray(prevList) ? prevList : [];
  return prevList.filter((item) => String(item?.id ?? '') !== cleanTarget);
}

/**
 * Verifikasi sesi terautentikasi langsung ke server Supabase sebelum operasi mutasi.
 * Selaras dengan aturan RBAC/RLS pada public.user_roles (sekretaris, bendahara, panitia).
 */
export async function verifyAuthorizedAdmin(
  supabaseClient,
  {
    allowPengurus = false,
    allowPanitia = false,
    allowBendahara = false,
    requiredKegiatanId = null,
  } = {}
) {
  const denied = { authorized: false, isSuperAdmin: false, email: '', roles: [] };
  if (!supabaseClient?.auth) return denied;

  try {
    const { data, error } = await supabaseClient.auth.getUser();
    const user = data?.user;
    if (error || !user) return denied;

    const email = normalizeEmail(user.email);
    const appRole = String(user.app_metadata?.role || '').trim().toLowerCase();

    if (email === ENV_ADMIN_EMAIL || appRole === 'admin' || appRole === 'superadmin') {
      return { authorized: true, isSuperAdmin: true, email, roles: ['admin'] };
    }

    if (allowPengurus || allowPanitia || allowBendahara) {
      const { data: userRoleRows, error: roleErr } = await supabaseClient
        .from('user_roles')
        .select('role, kegiatan_id')
        .ilike('user_email', email);

      if (roleErr) return { ...denied, email };

      const normalizedRows = (Array.isArray(userRoleRows) ? userRoleRows : []).map((r) => ({
        role: String(r?.role || '').trim().toLowerCase(),
        kegiatan_id: r?.kegiatan_id ?? null,
      }));

      const activeRoles = new Set(normalizedRows.map((r) => r.role).filter(Boolean));

      const isPengurus = activeRoles.has('sekretaris') || activeRoles.has('pengurus_kelas');
      const isBendahara = activeRoles.has('bendahara');

      const panitiaRows = normalizedRows.filter(
        (r) => r.role === 'panitia' || r.role === 'panitia_event'
      );
      const isPanitia =
        panitiaRows.length > 0 &&
        (!requiredKegiatanId ||
          panitiaRows.some(
            (r) =>
              r.kegiatan_id === null ||
              String(r.kegiatan_id) === String(requiredKegiatanId)
          ));

      if (
        (allowPengurus && isPengurus) ||
        (allowPanitia && isPanitia) ||
        (allowBendahara && isBendahara)
      ) {
        return {
          authorized: true,
          isSuperAdmin: false,
          email,
          roles: Array.from(activeRoles),
        };
      }

      return { ...denied, email, roles: Array.from(activeRoles) };
    }

    return { ...denied, email };
  } catch {
    return denied;
  }
}

/**
 * Pembatas laju aksi klien (anti-spam & proteksi klik ganda beruntun).
 */
export function createActionRateLimiter(cooldownMs = 1200) {
  let lastAllowedTs = 0;
  return {
    tryAcquire() {
      const now = Date.now();
      if (now - lastAllowedTs < cooldownMs) return false;
      lastAllowedTs = now;
      return true;
    },
    reset() {
      lastAllowedTs = 0;
    },
  };
}

export function createDebouncedFn(fn, delayMs = 350) {
  let timerId = null;
  const debounced = (...args) => {
    if (timerId) clearTimeout(timerId);
    timerId = setTimeout(() => {
      timerId = null;
      fn(...args);
    }, delayMs);
  };
  debounced.cancel = () => {
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
  };
  return debounced;
}

export function createThrottledFn(fn, waitMs = 250) {
  let lastRun = 0;
  let trailingTimer = null;
  let lastArgs = null;

  const throttled = (...args) => {
    const now = Date.now();
    const remaining = waitMs - (now - lastRun);
    lastArgs = args;

    if (remaining <= 0 || remaining > waitMs) {
      if (trailingTimer) {
        clearTimeout(trailingTimer);
        trailingTimer = null;
      }
      lastRun = now;
      fn(...args);
    } else if (!trailingTimer) {
      trailingTimer = setTimeout(() => {
        lastRun = Date.now();
        trailingTimer = null;
        if (lastArgs) fn(...lastArgs);
      }, remaining);
    }
  };

  throttled.cancel = () => {
    if (trailingTimer) {
      clearTimeout(trailingTimer);
      trailingTimer = null;
    }
    lastArgs = null;
  };

  return throttled;
}

export async function copyToClipboard(text) {
  const value = String(text ?? '');
  if (!value || typeof window === 'undefined') return false;

  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Lanjut ke fallback textarea
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return Boolean(ok);
  } catch {
    return false;
  }
}

export function formatTanggalIndo(dateInput, { withDay = false, withTime = false } = {}) {
  if (!dateInput) return '';
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return '';

  const options = {
    ...(withDay ? { weekday: 'long' } : {}),
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  };

  return withTime
    ? date.toLocaleString('id-ID', options)
    : date.toLocaleDateString('id-ID', options);
}

export function formatDeadlineBadge(deadlineInput) {
  if (!deadlineInput) {
    return { label: 'Tanpa tenggat', isOverdue: false, isUrgent: false, diffMs: null };
  }

  const target = deadlineInput instanceof Date ? deadlineInput : new Date(deadlineInput);
  if (Number.isNaN(target.getTime())) {
    return { label: String(deadlineInput), isOverdue: false, isUrgent: false, diffMs: null };
  }

  const diffMs = target.getTime() - Date.now();
  const absMins = Math.floor(Math.abs(diffMs) / 60000);
  const absHours = Math.floor(absMins / 60);
  const absDays = Math.floor(absHours / 24);

  if (diffMs < 0) {
    if (absHours < 1) return { label: 'Lewat barusan', isOverdue: true, isUrgent: true, diffMs };
    if (absHours < 24) {
      return { label: `Lewat ${absHours} jam`, isOverdue: true, isUrgent: true, diffMs };
    }
    return { label: `Lewat ${absDays} hari`, isOverdue: true, isUrgent: true, diffMs };
  }

  if (absHours < 1) {
    return {
      label: `${Math.max(1, absMins)} menit lagi`,
      isOverdue: false,
      isUrgent: true,
      diffMs,
    };
  }
  if (absHours < 24) {
    return { label: `${absHours} jam lagi`, isOverdue: false, isUrgent: true, diffMs };
  }
  if (absDays === 1) {
    return { label: 'Besok', isOverdue: false, isUrgent: true, diffMs };
  }
  if (absDays <= 3) {
    return { label: `${absDays} hari lagi`, isOverdue: false, isUrgent: true, diffMs };
  }
  return { label: `${absDays} hari lagi`, isOverdue: false, isUrgent: false, diffMs };
}

export function parsePembicaraList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        if (typeof item === 'string') return { nama: item.trim(), peran: '' };
        if (item && typeof item === 'object') {
          return {
            nama: String(item.nama || '').trim(),
            peran: String(item.peran || '').trim(),
          };
        }
        return null;
      })
      .filter((item) => item && item.nama);
  }

  const str = String(raw).trim();
  if (!str) return [];

  if (str.startsWith('[')) {
    try {
      const parsed = safeJsonParse(str);
      if (Array.isArray(parsed)) {
        return parsePembicaraList(parsed);
      }
    } catch {
      // Fallback ke teks tunggal jika bukan JSON valid
    }
  }

  return [{ nama: str, peran: '' }];
}