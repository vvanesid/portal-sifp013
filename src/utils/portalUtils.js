const ENV_ADMIN_EMAIL = String(import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com')
  .trim()
  .toLowerCase();

const STORAGE_VAULT_KEY = 'sifp013_vault_seed_v1';
const SENSITIVE_CACHE_PREFIXES = ['sifp013_', 'tugas_kuliah_cache', 'tugas_done_'];
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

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
 * Memvalidasi dan menormalisasi URL avatar agar hanya memakai HTTPS publik
 * (termasuk ImgBB i.ibb.co) atau URL blob: satu-origin saat pratinjau lokal.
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

  const clean = sanitizeHttpUrl(trimmed);
  if (!clean) return '';

  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }
    if (isRestrictedHost(parsed.hostname)) {
      return '';
    }
    // Paksa HTTPS untuk host pihak ketiga eksternal
    if (parsed.protocol === 'http:') {
      parsed.protocol = 'https:';
    }
    return parsed.href;
  } catch {
    return '';
  }
}

export function isValidHttpUrl(rawUrl, options = {}) {
  return Boolean(sanitizeHttpUrl(rawUrl, options));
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