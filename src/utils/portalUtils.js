const ENV_ADMIN_EMAIL = String(import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com')
  .trim()
  .toLowerCase();

export const PORTAL_IDENTITY = Object.freeze({
  classCode: '04SIFP013',
  classSuffix: 'SIFP013',
  shortLabel: 'SI UNPAM',
  activeSemester: 4,
  formatClassCode(semester) {
    const num = Number(semester);
    const validSmt =
      Number.isInteger(num) && num >= 1 && num <= 14 ? num : this.activeSemester;
    return `${String(validSmt).padStart(2, '0')}${this.classSuffix}`;
  },
});

export const PORTAL_RELEASE_META = Object.freeze({
  version: '2.0.0-rc.1',
  channel: 'rc',
  aiScopeEnabled: false,
});

export const V1_FEATURE_FLAG_DEFAULTS = Object.freeze({
  modul_forum: true,
  modul_kegiatan: true,
  modul_seminar: true,
  modul_randomizer: true,
  verifikasi_nim_eksternal: true,
});

export const V2_FEATURE_FLAG_DEFAULTS = Object.freeze({
  knowledge_hub: false,
  community_polling: false,
  academic_analytics: false,
  experimental_ui: false,
  study_groups: false,
  collaborative_notes: false,
  smart_recommendations: false,
  academic_yearbook: false,
  study_focus_mode: false,
  achievement_system: false,
  community_insights: false,
});

export const FEATURE_FLAG_DEFAULTS = Object.freeze({
  ...V1_FEATURE_FLAG_DEFAULTS,
  ...V2_FEATURE_FLAG_DEFAULTS,
});

export const UPVOTE_BUTTON_CLASSES = Object.freeze({
  active:
    'bg-[var(--accent-royal)] text-white border-[var(--accent-royal)] glow-upvote-active',
  inactive:
    'bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] text-[var(--text-primary)] border-[var(--border-widget)]',
});

/**
 * Pesan anti-enumeration terpusat agar tidak membocorkan struktur rute atau keberadaan thread privat.
 */
export const SAFE_ACCESS_DENIED_MESSAGES = Object.freeze({
  ROUTE_UNAVAILABLE: 'Halaman tidak tersedia.',
  THREAD_UNAVAILABLE: 'Diskusi tidak ditemukan atau tidak dapat diakses.',
  AUTH_REQUIRED: 'Masuk akun untuk membuka halaman ini.',
  FORBIDDEN: 'Anda tidak memiliki izin untuk membuka halaman ini.',
});

const WEAK_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password1',
  'password123',
  'qwerty123',
  'admin123',
  'unpam123',
  'sifp013',
  '03sifp013',
  '04sifp013',
]);

export const HAPTIC_PREF_STORAGE_KEY = 'sifp013_haptic_enabled';
export const PWA_DISMISS_AT_KEY = 'sifp013_pwa_dismissed_at';
export const PWA_DISMISS_COUNT_KEY = 'sifp013_pwa_dismiss_count';
export const FORUM_DENSITY_STORAGE_KEY = 'sifp013_forum_density';
export const NOTICE_DISMISS_STORAGE_KEY = 'sifp013_notice_dismissed_v1';
export const UI_PREFS_STORAGE_KEY = 'sifp013_ui_prefs_v1';
export const OFFLINE_QUEUE_STORAGE_PREFIX = 'sifp013_offline_queue_v1_';

const MAX_OFFLINE_QUEUE_ITEMS = 25;
const flushingOfflineScopes = new Set();

const LEGACY_PWA_DISMISS_AT_KEY = 'sifp013_pwa_install_dismissed_at';
const PWA_COOLDOWN_FIRST_MS = 7 * 24 * 60 * 60 * 1000;
const PWA_COOLDOWN_REPEAT_MS = 30 * 24 * 60 * 60 * 1000;

const STORAGE_VAULT_KEY = 'sifp013_vault_seed_v1';
const PENDING_ROUTE_STORAGE_KEY = 'sifp013_pending_route_v1';
const PENDING_THREAD_STORAGE_KEY = 'sifp013_pending_forum_thread_v1';
const ACTIVE_ROUTE_STORAGE_KEY = 'sifp013_active_route_v1';
const PENDING_ROUTE_TTL_MS = 10 * 60 * 1000;
const SENSITIVE_CACHE_PREFIXES = [
  'sifp013_',
  'sifp013_forum_draft_',
  OFFLINE_QUEUE_STORAGE_PREFIX,
  'beranda_dashboard_cache_',
  'makrab_status_cache',
  'tugas_kuliah_cache',
  'tugas_done_',
];
const PRESERVED_UI_PREF_KEYS = new Set([
  HAPTIC_PREF_STORAGE_KEY,
  PWA_DISMISS_AT_KEY,
  PWA_DISMISS_COUNT_KEY,
  LEGACY_PWA_DISMISS_AT_KEY,
  FORUM_DENSITY_STORAGE_KEY,
  NOTICE_DISMISS_STORAGE_KEY,
  UI_PREFS_STORAGE_KEY,
]);
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const VALID_ACCENTS = new Set(['blue', 'cyan', 'indigo', 'emerald']);
const VALID_FONT_SCALES = new Set(['normal', 'large']);
const VALID_MOTIONS = new Set(['system', 'reduced']);
const VALID_DENSITIES = new Set(['comfortable', 'compact']);

export const DEFAULT_UI_PREFS = Object.freeze({
  accent: 'blue',
  fontScale: 'normal',
  motion: 'system',
  density: 'comfortable',
});

export const DEFAULT_PRODUCTION_ORIGINS = Object.freeze([
  'https://sifp013.vercel.app',
  'https://portal-sifp013.vercel.app',
  'https://sysverse.site',
  'https://www.sysverse.site',
]);
const DEV_LOCAL_ORIGINS = Object.freeze([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);
export const TRUSTED_AVATAR_CDN_HOSTS = Object.freeze(['i.ibb.co', 'i.ibb.co.com']);

export const MAX_RANDOMIZER_HISTORY = 20;
const MAX_RANDOMIZER_GROUPS = 50;
const MAX_RANDOMIZER_MEMBERS_PER_GROUP = 100;
const MAX_TELEMETRY_EVENTS = 20;
const clientTelemetryBuffer = [];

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
  KALENDER_UPDATED: 'sifp013-kalender-updated',
  UI_PREFS_UPDATED: 'sifp013-ui-prefs-updated',
};

/**
 * Normalisasi peta Feature Flags (5 flag V1.x default true, 11 flag V2.0/eksperimental default false).
 */
export function normalizeFeatureFlags(raw) {
  const merged = { ...FEATURE_FLAG_DEFAULTS };
  if (!raw) return merged;

  if (Array.isArray(raw)) {
    raw.forEach((item) => {
      const key = sanitizePlainText(item?.kode || item?.id || '', {
        maxLen: 64,
        preserveNewlines: false,
      });
      if (key && !FORBIDDEN_JSON_KEYS.has(key) && typeof item?.aktif === 'boolean') {
        merged[key] = item.aktif;
      }
    });
    return merged;
  }

  if (typeof raw === 'object') {
    if (Array.isArray(raw.items)) {
      return normalizeFeatureFlags(raw.items);
    }
    if (raw.flags && typeof raw.flags === 'object' && !Array.isArray(raw.flags)) {
      return normalizeFeatureFlags(raw.flags);
    }
    Object.entries(raw).forEach(([rawKey, val]) => {
      const key = sanitizePlainText(rawKey, { maxLen: 64, preserveNewlines: false });
      if (key && !FORBIDDEN_JSON_KEYS.has(key) && typeof val === 'boolean') {
        merged[key] = val;
      }
    });
  }

  return merged;
}

/**
 * Evaluasi fail-closed untuk flag V2.0/eksperimental dan tetap aman (true) untuk flag V1.x.
 */
export function evaluateFeatureFlag(flagMap, kode) {
  const cleanKey = sanitizePlainText(kode || '', { maxLen: 64, preserveNewlines: false });
  if (!cleanKey || FORBIDDEN_JSON_KEYS.has(cleanKey)) return false;

  if (
    flagMap &&
    typeof flagMap === 'object' &&
    !Array.isArray(flagMap) &&
    typeof flagMap[cleanKey] === 'boolean'
  ) {
    return flagMap[cleanKey];
  }

  if (Object.prototype.hasOwnProperty.call(FEATURE_FLAG_DEFAULTS, cleanKey)) {
    return FEATURE_FLAG_DEFAULTS[cleanKey];
  }

  return false;
}

/**
 * Preferensi Adaptive UI V2.0 (non-PII, lulus WCAG 2.2 AA+).
 */
export function normalizeUiPreferences(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    accent: VALID_ACCENTS.has(src.accent) ? src.accent : DEFAULT_UI_PREFS.accent,
    fontScale: VALID_FONT_SCALES.has(src.fontScale)
      ? src.fontScale
      : DEFAULT_UI_PREFS.fontScale,
    motion: VALID_MOTIONS.has(src.motion) ? src.motion : DEFAULT_UI_PREFS.motion,
    density: VALID_DENSITIES.has(src.density) ? src.density : DEFAULT_UI_PREFS.density,
  };
}

export function readUiPreferences() {
  return normalizeUiPreferences(readStorageJson(UI_PREFS_STORAGE_KEY, DEFAULT_UI_PREFS));
}

export function applyUiPreferencesToDocument(rawPrefs) {
  if (typeof document === 'undefined') return normalizeUiPreferences(rawPrefs);
  const prefs = normalizeUiPreferences(rawPrefs);
  const root = document.documentElement;

  if (prefs.accent === 'blue') {
    root.removeAttribute('data-accent');
  } else {
    root.setAttribute('data-accent', prefs.accent);
  }

  if (prefs.fontScale === 'normal') {
    root.removeAttribute('data-font-scale');
  } else {
    root.setAttribute('data-font-scale', prefs.fontScale);
  }

  if (prefs.motion === 'system') {
    root.removeAttribute('data-motion');
  } else {
    root.setAttribute('data-motion', prefs.motion);
  }

  root.setAttribute('data-density', prefs.density);
  return prefs;
}

export function writeUiPreferences(nextPrefs) {
  const merged = normalizeUiPreferences({ ...readUiPreferences(), ...(nextPrefs || {}) });
  writeStorageJson(UI_PREFS_STORAGE_KEY, merged);
  applyUiPreferencesToDocument(merged);
  emitPortalEvent(PORTAL_EVENTS.UI_PREFS_UPDATED, merged);
  return merged;
}

/**
 * Sumber kebenaran tunggal (Single Source of Truth) untuk allowlist rute, RBAC & kebijakan indeks SEO.
 */
export const PORTAL_ROUTE_CONFIG = Object.freeze({
  beranda: Object.freeze({
    id: 'beranda',
    title: 'Beranda',
    access: 'public',
    indexable: true,
    description:
      'Portal informasi kelas 04SIFP013 Sistem Informasi: jadwal kuliah, tugas, pengumuman kelas, dan agenda seminar.',
  }),
  forum: Object.freeze({
    id: 'forum',
    title: 'Forum Diskusi',
    access: 'public',
    indexable: false,
    featureFlag: 'modul_forum',
    allowFeatureLockedPage: true,
    description: 'Ruang diskusi internal anggota kelas SIFP013.',
  }),
  login: Object.freeze({
    id: 'login',
    title: 'Masuk',
    access: 'guest-only',
    indexable: false,
    description: 'Masuk ke akun anggota Portal SIFP013.',
  }),
  register: Object.freeze({
    id: 'register',
    title: 'Daftar',
    access: 'guest-only',
    indexable: false,
    description: 'Aktivasi akun anggota kelas Portal SIFP013.',
  }),
  'register-eksternal': Object.freeze({
    id: 'register-eksternal',
    title: 'Daftar Eksternal',
    access: 'guest-only',
    indexable: false,
    featureFlag: 'verifikasi_nim_eksternal',
    featureFallbackRoute: 'login',
    description: 'Pendaftaran tamu terverifikasi Portal SIFP013.',
  }),
  profil: Object.freeze({
    id: 'profil',
    title: 'Profil Saya',
    access: 'auth',
    indexable: false,
    description: 'Pengaturan profil dan keamanan akun anggota.',
  }),
  'admin-panel': Object.freeze({
    id: 'admin-panel',
    title: 'Panel Pengelola',
    access: 'admin-access',
    indexable: false,
    requireServerVerify: true,
    description: 'Panel pengelolaan internal kelas SIFP013.',
  }),
  jadwal: Object.freeze({
    id: 'jadwal',
    title: 'Jadwal Kuliah',
    access: 'super-admin',
    indexable: false,
    description: 'Pengelolaan jadwal kuliah kelas SIFP013.',
  }),
  tugas: Object.freeze({
    id: 'tugas',
    title: 'Daftar Tugas',
    access: 'super-admin',
    indexable: false,
    description: 'Pengelolaan tugas kuliah kelas SIFP013.',
  }),
  matkul: Object.freeze({
    id: 'matkul',
    title: 'Mata Kuliah',
    access: 'super-admin',
    indexable: false,
    description: 'Pengelolaan mata kuliah kelas SIFP013.',
  }),
  anggota: Object.freeze({
    id: 'anggota',
    title: 'Data Mahasiswa',
    access: 'super-admin',
    indexable: false,
    description: 'Direktori anggota kelas SIFP013.',
  }),
  randomizer: Object.freeze({
    id: 'randomizer',
    title: 'Acak Kelompok',
    access: 'super-admin',
    indexable: false,
    description: 'Pembagian kelompok acak kelas SIFP013.',
  }),
  kegiatan: Object.freeze({
    id: 'kegiatan',
    title: 'Kegiatan',
    access: 'super-admin',
    indexable: false,
    description: 'Agenda kegiatan dan makrab kelas SIFP013.',
  }),
});

const ROUTE_ALIASES = Object.freeze({
  home: 'beranda',
  auth: 'login',
  admin: 'admin-panel',
  panel: 'admin-panel',
  profile: 'profil',
});

export const VALID_PORTAL_ROUTES = Object.freeze(Object.keys(PORTAL_ROUTE_CONFIG));
const VALID_PORTAL_ROUTE_SET = new Set(VALID_PORTAL_ROUTES);

export const ADMIN_ONLY_ROUTES = Object.freeze(
  VALID_PORTAL_ROUTES.filter((id) => PORTAL_ROUTE_CONFIG[id].access === 'super-admin')
);

export const PORTAL_ROUTE_TITLES = Object.freeze(
  VALID_PORTAL_ROUTES.reduce((acc, id) => {
    acc[id] = PORTAL_ROUTE_CONFIG[id].title;
    return acc;
  }, {})
);

const SUPABASE_AUTH_CALLBACK_RE =
  /(?:^|[#&])(?:access_token|refresh_token|provider_token|expires_in|token_type|error|error_code|error_description)=|(?:^|[#&])type=(?:recovery|signup|magiclink|invite|email_change)\b/i;

const DANGEROUS_HASH_RE =
  /(?:[<>"'`\\]|javascript:|vbscript:|data:|%3c|%3e|%22|%27|\.\.|on[a-z]+\s*=|eval\s*\(|alert\s*\()/i;

const SAFE_THREAD_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Menghasilkan metadata SEO dinamis (title, description, robots, canonical) per rute.
 */
export function getRouteSeoMeta(rawRoute, aktifSmt = PORTAL_IDENTITY.activeSemester) {
  const resolved = resolvePortalRouteId(rawRoute) || 'beranda';
  const cfg = PORTAL_ROUTE_CONFIG[resolved] || PORTAL_ROUTE_CONFIG.beranda;
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);
  const indexable = Boolean(cfg.indexable);

  let canonicalUrl = 'https://sysverse.site/';
  if (typeof window !== 'undefined' && window.location?.origin) {
    const trustedOrigin = normalizeTrustedOrigin(window.location.origin, {
      allowLocalHttp: false,
    });
    if (trustedOrigin) {
      canonicalUrl = `${trustedOrigin}/`;
    }
  }

  return {
    route: resolved,
    title: `${cfg.title} • ${kodeKelas}`,
    description: cfg.description || `Portal kelas ${kodeKelas} (${PORTAL_IDENTITY.shortLabel}).`,
    robots: indexable ? 'index, follow' : 'noindex, nofollow',
    indexable,
    canonicalUrl,
  };
}

/**
 * Validator returnUrl ketat (same-origin allowlist route only, anti open-redirect).
 */
export function sanitizeReturnRoute(rawRoute) {
  const resolved = resolvePortalRouteId(rawRoute);
  if (!resolved) return null;
  const cfg = PORTAL_ROUTE_CONFIG[resolved];
  if (!cfg || cfg.access === 'guest-only' || resolved === 'beranda') return null;
  return resolved;
}

/**
 * Logger keamanan klien ringan dengan redaksi otomatis PII/token/password.
 */
export function logSafeSecurityEvent(eventType, detail = {}) {
  if (typeof window === 'undefined') return;
  try {
    const safeType = sanitizePlainText(eventType || 'security_event', { maxLen: 48 });
    const safeDetail = {};
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      Object.entries(detail).forEach(([k, v]) => {
        const lowerKey = String(k || '').toLowerCase();
        if (
          FORBIDDEN_JSON_KEYS.has(lowerKey) ||
          /(password|token|secret|email|nim|kode|auth|cookie)/.test(lowerKey)
        ) {
          return;
        }
        safeDetail[k] = sanitizePlainText(String(v ?? ''), { maxLen: 80 });
      });
    }
    if (import.meta.env?.DEV) {
      // eslint-disable-next-line no-console
      console.info(`[PortalSecurity:${safeType}]`, safeDetail);
    }
  } catch {
    // Jangan pernah melempar error dari logger
  }
}

/**
 * Ring buffer telemetry error klien (di memori saja, teredaksi total dari PII/token/stack trace).
 */
export function recordClientTelemetryError(source = 'runtime', errOrMsg = '') {
  try {
    const safeSource = sanitizePlainText(source || 'runtime', { maxLen: 36 }) || 'runtime';
    const rawMsg =
      typeof errOrMsg === 'string'
        ? errOrMsg
        : String(errOrMsg?.name || errOrMsg?.code || 'Error');
    const redactedMsg = sanitizePlainText(rawMsg, { maxLen: 100 })
      .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, '[redacted-email]')
      .replace(/\b(?:bearer|eyJ[a-zA-Z0-9_-]+)\b/gi, '[redacted-token]');

    clientTelemetryBuffer.push({
      ts: Date.now(),
      source: safeSource,
      code: redactedMsg || 'Error',
    });

    if (clientTelemetryBuffer.length > MAX_TELEMETRY_EVENTS) {
      clientTelemetryBuffer.splice(0, clientTelemetryBuffer.length - MAX_TELEMETRY_EVENTS);
    }
  } catch {
    // Jangan pernah melempar error dari telemetry
  }
}

export function readClientHealthSummary() {
  return {
    version: PORTAL_RELEASE_META.version,
    channel: PORTAL_RELEASE_META.channel,
    online: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
    errorCount: clientTelemetryBuffer.length,
    recentErrors: clientTelemetryBuffer.slice(-5),
  };
}

/**
 * Haptic feedback aman (hormati toggle sifp013_haptic_enabled & prefers-reduced-motion).
 */
export function triggerHaptic(duration = 10) {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (typeof navigator.vibrate !== 'function') return false;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  try {
    const saved = window.localStorage.getItem(HAPTIC_PREF_STORAGE_KEY);
    if (saved === 'false') return false;
    const ms = Math.max(4, Math.min(40, Number(duration) || 10));
    return Boolean(navigator.vibrate(ms));
  } catch {
    return false;
  }
}

/**
 * Mengecek apakah Pop-Up Install PWA sedang berada dalam masa cooldown bertingkat
 * (tutup ke-1: 7 hari, tutup ke-2 dan seterusnya: 30 hari).
 */
export function isPwaInstallInCooldown() {
  if (typeof window === 'undefined') return false;
  try {
    const rawAt =
      window.localStorage.getItem(PWA_DISMISS_AT_KEY) ||
      window.localStorage.getItem(LEGACY_PWA_DISMISS_AT_KEY);
    const dismissedAt = Number(rawAt || 0);
    if (!Number.isFinite(dismissedAt) || dismissedAt <= 0) return false;

    const count = Math.max(
      1,
      Math.floor(Number(window.localStorage.getItem(PWA_DISMISS_COUNT_KEY) || 1))
    );
    const ttlMs = count >= 2 ? PWA_COOLDOWN_REPEAT_MS : PWA_COOLDOWN_FIRST_MS;
    return Date.now() - dismissedAt < ttlMs;
  } catch {
    return false;
  }
}

/**
 * Mencatat penutupan Pop-Up Install PWA (baik dari tombol × maupun batal dialog browser).
 */
export function recordPwaInstallDismiss() {
  if (typeof window === 'undefined') return 1;
  try {
    const prevCount = Math.max(
      0,
      Math.floor(Number(window.localStorage.getItem(PWA_DISMISS_COUNT_KEY) || 0))
    );
    const nextCount = Math.min(99, prevCount + 1);
    window.localStorage.setItem(PWA_DISMISS_AT_KEY, String(Date.now()));
    window.localStorage.setItem(PWA_DISMISS_COUNT_KEY, String(nextCount));
    window.localStorage.removeItem(LEGACY_PWA_DISMISS_AT_KEY);
    return nextCount;
  } catch {
    return 1;
  }
}

/**
 * Membaca preferensi kepadatan kartu Forum ('comfortable' | 'compact').
 */
export function readForumDensity() {
  if (typeof window === 'undefined') return 'comfortable';
  try {
    const saved = window.localStorage.getItem(FORUM_DENSITY_STORAGE_KEY);
    return saved === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

/**
 * Menyimpan preferensi kepadatan kartu Forum ('comfortable' | 'compact').
 */
export function writeForumDensity(mode) {
  if (typeof window === 'undefined') return;
  const safeMode = mode === 'compact' ? 'compact' : 'comfortable';
  try {
    window.localStorage.setItem(FORUM_DENSITY_STORAGE_KEY, safeMode);
  } catch {
    // Abaikan jika localStorage dibatasi
  }
}

/**
 * Web Share API terpusat dengan validasi URL aman, penanganan AbortError senyap,
 * serta fallback otomatis ke salin clipboard.
 * Mengembalikan { ok, method: 'share' | 'clipboard' | 'aborted' | 'failed' }.
 */
export async function shareContent({ title = '', text = '', url = '' } = {}) {
  const safeTitle = sanitizePlainText(title, { maxLen: 140, preserveNewlines: false });
  const safeText = sanitizePlainText(text, { maxLen: 800, preserveNewlines: true });

  let safeUrl = '';
  const rawUrl = String(url || '').trim();
  if (rawUrl) {
    try {
      const parsed = new URL(
        rawUrl,
        typeof window !== 'undefined' ? window.location.origin : 'https://sysverse.site'
      );
      const isSameOrigin =
        typeof window !== 'undefined' && parsed.origin === window.location.origin;
      if (isSameOrigin || isTrustedOrigin(parsed.origin)) {
        safeUrl = parsed.href;
      } else {
        safeUrl = sanitizeHttpUrl(parsed.href, { httpsOnly: true }) || '';
      }
    } catch {
      safeUrl = '';
    }
  }

  const sharePayload = {};
  if (safeTitle) sharePayload.title = safeTitle;
  if (safeText) sharePayload.text = safeText;
  if (safeUrl) sharePayload.url = safeUrl;

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    Object.keys(sharePayload).length > 0
  ) {
    try {
      await navigator.share(sharePayload);
      return { ok: true, method: 'share' };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { ok: false, method: 'aborted' };
      }
      // Lanjut ke fallback clipboard bila share gagal
    }
  }

  const fallbackText =
    safeUrl && safeText && !safeText.includes(safeUrl)
      ? `${safeText}\n${safeUrl}`
      : safeUrl || safeText || safeTitle;

  if (!fallbackText) {
    return { ok: false, method: 'failed' };
  }

  const copied = await copyToClipboard(fallbackText);
  return { ok: copied, method: copied ? 'clipboard' : 'failed' };
}

/**
 * Satu sumber kapitalisasi nama tampilan publik lintas-komponen
 * (Navbar, Hero Beranda, Forum, ThreadDetailModal, ForumLeaderboardBar).
 */
export function resolveCanonicalDisplayName(
  profile = null,
  authMeta = null,
  email = '',
  fallback = 'Mahasiswa',
  { maxLen = 60 } = {}
) {
  const candidates = [
    profile?.nickname,
    authMeta?.nickname,
    profile?.username,
    authMeta?.username,
    profile?.nama,
    typeof email === 'string' && email.includes('@') ? email.split('@')[0] : '',
  ];

  for (let i = 0; i < candidates.length; i += 1) {
    const clean = sanitizePlainText(candidates[i], { maxLen, preserveNewlines: false });
    if (clean) return clean;
  }

  return sanitizePlainText(fallback, { maxLen, preserveNewlines: false }) || 'Mahasiswa';
}

/**
 * Validasi terpusat kekuatan kata sandi baru (pendaftaran & ubah kata sandi).
 * Tidak mengubah validasi login akun lama agar pengguna eksisting tetap dapat masuk.
 */
export function validateStrongPassword(pwd, context = {}) {
  const value = String(pwd || '');
  const checks = {
    minLen: value.length >= 8,
    hasLetter: /[A-Za-z]/.test(value),
    hasNumber: /\d/.test(value),
    hasUpperOrSymbol: /[A-Z]/.test(value) || /[^A-Za-z0-9]/.test(value),
  };

  if (!value) return null;

  const lower = value.toLowerCase();
  const cleanNim = String(context.nim || '').replace(/\D+/g, '').slice(0, 16);
  const cleanUser = String(context.username || '').trim().toLowerCase();

  if (WEAK_PASSWORDS.has(lower)) {
    return {
      valid: false,
      level: 1,
      label: 'Terlalu umum',
      textCls: 'text-[#F43F5E]',
      checks,
    };
  }

  const containsIdentity =
    (cleanNim.length >= 4 && lower.includes(cleanNim)) ||
    (cleanUser.length >= 4 && lower.includes(cleanUser));

  if (containsIdentity) {
    return {
      valid: false,
      level: 1,
      label: 'Hindari NIM/username',
      textCls: 'text-[#F43F5E]',
      checks,
    };
  }

  const baseValid = checks.minLen && checks.hasLetter && checks.hasNumber;
  let score = 0;
  if (checks.minLen) score += 1;
  if (checks.hasLetter && checks.hasNumber) score += 1;
  if (checks.hasUpperOrSymbol) score += 1;
  if (value.length >= 10 && /[A-Z]/.test(value) && /[^A-Za-z0-9]/.test(value)) score += 1;

  if (!baseValid || score <= 1) {
    return { valid: false, level: 1, label: 'Lemah', textCls: 'text-[#F43F5E]', checks };
  }
  if (score === 2) {
    return { valid: true, level: 2, label: 'Cukup', textCls: 'text-[#F59E0B]', checks };
  }
  if (score === 3) {
    return { valid: true, level: 3, label: 'Bagus', textCls: 'text-[#06B6D4]', checks };
  }
  return { valid: true, level: 4, label: 'Sangat Kuat', textCls: 'text-[#10B981]', checks };
}

/**
 * Pemetaan error terpusat (Supabase/jaringan/validasi/rate-limit) ke pesan ramah Bahasa Indonesia
 * tanpa mengekspos detail internal server atau stack trace.
 */
export function mapSupabaseError(err, fallbackMsg = 'Terjadi kesalahan. Coba lagi.') {
  if (!err) return fallbackMsg;
  const code = String(err?.code || '').trim();
  const status = Number(err?.status || err?.statusCode || 0);
  const msg = String(err?.message || err?.error_description || '').toLowerCase();

  if (
    code === '42501' ||
    status === 403 ||
    msg.includes('row-level security') ||
    msg.includes('permission denied')
  ) {
    return `${fallbackMsg} (izin ditolak).`;
  }
  if (code === '23505' || msg.includes('duplicate key') || msg.includes('already exists')) {
    return 'Data sudah terdaftar.';
  }
  if (code === '23502' || msg.includes('not-null')) {
    return 'Lengkapi kolom wajib terlebih dahulu.';
  }
  if (status === 401 || msg.includes('jwt expired') || msg.includes('invalid jwt')) {
    return 'Sesi berakhir. Masuk ulang.';
  }
  if (status === 429 || msg.includes('rate limit') || msg.includes('too many')) {
    return 'Terlalu banyak permintaan. Coba sebentar lagi.';
  }
  if (
    err?.name === 'AbortError' ||
    status >= 500 ||
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('load failed')
  ) {
    return `${fallbackMsg} (gangguan koneksi).`;
  }
  return fallbackMsg;
}

function isTransientNetworkOrServerError(err) {
  if (!err) return false;
  if (err?.name === 'AbortError') return false;
  const status = Number(err?.status || err?.statusCode || 0);
  const code = String(err?.code || '').trim();
  if (code === '42501' || code === '23505' || code === '23502') return false;
  if (status >= 400 && status < 500 && status !== 408) return false;
  if (status >= 500 || status === 408) return true;
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('load failed') ||
    msg.includes('fetch')
  );
}

/**
 * Menjalankan operasi asinkron dengan exponential backoff retry terbatas
 * khusus untuk error jaringan/5xx transien (tidak mengulang error RLS/4xx).
 */
export async function withTransientRetry(
  fn,
  { retries = 2, baseDelayMs = 350, signal = null } = {}
) {
  let attempt = 0;
  let lastError = null;

  while (attempt <= retries) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const result = await fn(attempt);
      if (result && typeof result === 'object' && result.error && attempt < retries) {
        if (isTransientNetworkOrServerError(result.error)) {
          lastError = result.error;
          const wait = baseDelayMs * Math.pow(2, attempt);
          await new Promise((resolve) => window.setTimeout(resolve, wait));
          attempt += 1;
          continue;
        }
      }
      return result;
    } catch (err) {
      lastError = err;
      if (attempt >= retries || !isTransientNetworkOrServerError(err)) {
        throw err;
      }
      const wait = baseDelayMs * Math.pow(2, attempt);
      await new Promise((resolve) => window.setTimeout(resolve, wait));
      attempt += 1;
    }
  }

  throw lastError;
}

/**
 * Validasi ketat parameter ID thread untuk deep-link (/forum?thread={id} / #forum?thread={id}).
 */
export function sanitizeThreadIdParam(rawId) {
  if (typeof rawId !== 'string') return null;
  const clean = stripControlChars(rawId, false).trim();
  if (!clean || !SAFE_THREAD_ID_RE.test(clean)) return null;
  return clean;
}

export function isValidPortalRoute(routeId) {
  if (typeof routeId !== 'string') return false;
  const clean = routeId.trim().toLowerCase();
  if (!clean || FORBIDDEN_JSON_KEYS.has(clean)) return false;
  return VALID_PORTAL_ROUTE_SET.has(clean);
}

export function resolvePortalRouteId(rawRoute) {
  if (typeof rawRoute !== 'string') return null;
  const clean = stripControlChars(rawRoute, false).trim().toLowerCase();
  if (!clean || clean.length > 64 || FORBIDDEN_JSON_KEYS.has(clean)) return null;
  if (VALID_PORTAL_ROUTE_SET.has(clean)) return clean;
  if (Object.prototype.hasOwnProperty.call(ROUTE_ALIASES, clean)) {
    return ROUTE_ALIASES[clean];
  }
  return null;
}

export function isSupabaseAuthCallbackHash(rawHash = '') {
  const str = String(rawHash || '').trim();
  if (!str) return false;
  if (str.toLowerCase() === '#reset-password' || str.toLowerCase() === '#/reset-password') {
    return true;
  }
  return SUPABASE_AUTH_CALLBACK_RE.test(str);
}

export function isDangerousHashPayload(rawHash = '') {
  const str = String(rawHash || '');
  if (!str) return false;
  if (str.length > 256) return true;
  if (DANGEROUS_HASH_RE.test(str)) return true;
  try {
    const decoded = decodeURIComponent(str);
    if (DANGEROUS_HASH_RE.test(decoded)) return true;
  } catch {
    return true;
  }
  return false;
}

/**
 * Membangun URL bersih History API ('/', '/forum', '/forum?thread=...', '/profil').
 */
export function buildSafeRoutePath(routeId, { threadId = null } = {}) {
  const resolved = resolvePortalRouteId(routeId) || 'beranda';
  if (resolved === 'beranda') return '/';
  if (resolved === 'forum' && threadId) {
    const safeThread = sanitizeThreadIdParam(String(threadId));
    if (safeThread) return `/forum?thread=${encodeURIComponent(safeThread)}`;
  }
  return `/${resolved}`;
}

/**
 * Mem-parsing lokasi browser (History API pathname + search) sekaligus mendukung
 * fallback otomatis dari bookmark hash lama (#forum, #profil, #forum?thread=...).
 */
export function parseSafeRouteFromLocation(
  rawPathname = '/',
  rawSearch = '',
  rawHash = ''
) {
  const hashStr = String(rawHash || '').trim();
  const pathStr = String(rawPathname || '/').trim();
  const searchStr = String(rawSearch || '').trim();

  if (hashStr && isSupabaseAuthCallbackHash(hashStr)) {
    return {
      route: 'beranda',
      threadId: null,
      canonicalUrl: '/',
      isAuthCallback: true,
      isInvalid: false,
      isDangerous: false,
      needsCanonicalReplace: false,
    };
  }

  // Fallback kompatibel untuk bookmark hash lama (#forum, #profil, #forum?thread=...)
  if (hashStr && hashStr !== '#' && hashStr !== '#/') {
    const parsedHash = parseSafeRouteFromHash(hashStr);
    const canonicalUrl = buildSafeRoutePath(parsedHash.route, {
      threadId: parsedHash.threadId,
    });
    return {
      route: parsedHash.route,
      threadId: parsedHash.threadId,
      canonicalUrl,
      isAuthCallback: false,
      isInvalid: parsedHash.isInvalid,
      isDangerous: parsedHash.isDangerous,
      needsCanonicalReplace: true,
    };
  }

  if (isDangerousHashPayload(pathStr) || isDangerousHashPayload(searchStr)) {
    return {
      route: 'beranda',
      threadId: null,
      canonicalUrl: '/',
      isAuthCallback: false,
      isInvalid: true,
      isDangerous: true,
      needsCanonicalReplace: true,
    };
  }

  const trimmedPath = pathStr.replace(/^\/+|\/+$/g, '').toLowerCase();
  let queryThreadId = null;
  if (searchStr) {
    try {
      queryThreadId = sanitizeThreadIdParam(new URLSearchParams(searchStr).get('thread'));
    } catch {
      queryThreadId = null;
    }
  }

  if (!trimmedPath || trimmedPath === 'index.html') {
    if (queryThreadId) {
      return {
        route: 'forum',
        threadId: queryThreadId,
        canonicalUrl: buildSafeRoutePath('forum', { threadId: queryThreadId }),
        isAuthCallback: false,
        isInvalid: false,
        isDangerous: false,
        needsCanonicalReplace: true,
      };
    }
    return {
      route: 'beranda',
      threadId: null,
      canonicalUrl: '/',
      isAuthCallback: false,
      isInvalid: false,
      isDangerous: false,
      needsCanonicalReplace: pathStr !== '/' || Boolean(searchStr),
    };
  }

  const firstSegment = trimmedPath.split('/')[0];
  const resolved = resolvePortalRouteId(firstSegment);
  if (!resolved) {
    return {
      route: 'beranda',
      threadId: null,
      canonicalUrl: '/',
      isAuthCallback: false,
      isInvalid: true,
      isDangerous: FORBIDDEN_JSON_KEYS.has(firstSegment),
      needsCanonicalReplace: true,
    };
  }

  const validThreadId = resolved === 'forum' ? queryThreadId : null;
  const canonicalUrl = buildSafeRoutePath(resolved, { threadId: validThreadId });
  const currentCombined = `${pathStr}${searchStr}`;

  return {
    route: resolved,
    threadId: validThreadId,
    canonicalUrl,
    isAuthCallback: false,
    isInvalid: false,
    isDangerous: false,
    needsCanonicalReplace: currentCombined !== canonicalUrl || Boolean(hashStr),
  };
}

/**
 * Segera membersihkan token autentikasi Supabase (#access_token, #refresh_token, #type=recovery)
 * dari URL & browser history setelah sesi selesai dibaca.
 */
export function scrubAuthCallbackHash(fallbackUrl = '/') {
  if (typeof window === 'undefined') return false;
  try {
    const currentHash = window.location.hash || '';
    if (!isSupabaseAuthCallbackHash(currentHash)) return false;
    const safeTarget =
      typeof fallbackUrl === 'string' && fallbackUrl.startsWith('/')
        ? fallbackUrl
        : '/';
    const routeSegment = safeTarget.replace(/^\/+/, '').split('?')[0] || 'beranda';
    window.history.replaceState({ route: routeSegment }, '', safeTarget);
    return true;
  } catch {
    return false;
  }
}

/**
 * Mem-parsing & mensanitasi window.location.hash terhadap strict route allowlist.
 * Mendukung deep-link forum tervalidasi (#forum?thread={id}) sambil membuang parameter query liar.
 */
export function parseSafeRouteFromHash(rawHash = '') {
  const raw = String(rawHash || '').trim();
  if (!raw || raw === '#' || raw === '#/') {
    return {
      route: 'beranda',
      threadId: null,
      canonicalHash: '#beranda',
      isAuthCallback: false,
      isInvalid: false,
      isDangerous: false,
      needsCanonicalReplace: raw !== '#beranda',
    };
  }

  if (isSupabaseAuthCallbackHash(raw)) {
    return {
      route: 'beranda',
      threadId: null,
      canonicalHash: '#beranda',
      isAuthCallback: true,
      isInvalid: false,
      isDangerous: false,
      needsCanonicalReplace: false,
    };
  }

  if (isDangerousHashPayload(raw)) {
    return {
      route: 'beranda',
      threadId: null,
      canonicalHash: '#beranda',
      isAuthCallback: false,
      isInvalid: true,
      isDangerous: true,
      needsCanonicalReplace: true,
    };
  }

  const withoutPrefix = raw.replace(/^#\/?/, '');
  const qIdx = withoutPrefix.indexOf('?');
  const pathPart = qIdx === -1 ? withoutPrefix : withoutPrefix.slice(0, qIdx);
  const queryPart = qIdx === -1 ? '' : withoutPrefix.slice(qIdx + 1);

  const stripped = pathPart.split('/')[0].trim().toLowerCase();
  if (!stripped || FORBIDDEN_JSON_KEYS.has(stripped)) {
    return {
      route: 'beranda',
      threadId: null,
      canonicalHash: '#beranda',
      isAuthCallback: false,
      isInvalid: true,
      isDangerous: FORBIDDEN_JSON_KEYS.has(stripped),
      needsCanonicalReplace: true,
    };
  }

  const resolved = resolvePortalRouteId(stripped);
  if (!resolved) {
    return {
      route: 'beranda',
      threadId: null,
      canonicalHash: '#beranda',
      isAuthCallback: false,
      isInvalid: true,
      isDangerous: false,
      needsCanonicalReplace: true,
    };
  }

  let threadId = null;
  if (resolved === 'forum' && queryPart) {
    try {
      const params = new URLSearchParams(queryPart);
      threadId = sanitizeThreadIdParam(params.get('thread'));
    } catch {
      threadId = null;
    }
  }

  const canonicalHash =
    resolved === 'forum' && threadId
      ? `#forum?thread=${encodeURIComponent(threadId)}`
      : `#${resolved}`;

  return {
    route: resolved,
    threadId,
    canonicalHash,
    isAuthCallback: false,
    isInvalid: false,
    isDangerous: false,
    needsCanonicalReplace: raw !== canonicalHash,
  };
}

/**
 * Mengevaluasi hak akses pengguna terhadap suatu rute berdasarkan matriks RBAC terpusat
 * dengan kode status HTTP semantik (200 / 401 / 403 / 404) & pesan anti-enumeration generik.
 */
export function evaluateRouteAccess(
  rawRoute,
  {
    authReady = false,
    isGuest = true,
    isSuperAdmin = false,
    hasAdminAccess = false,
    adminAccessLoading = false,
    isFiturAktif = null,
  } = {}
) {
  const route = resolvePortalRouteId(rawRoute);
  if (!route) {
    return {
      allowed: false,
      status: 'denied',
      httpStatus: 404,
      route: 'beranda',
      redirectTo: 'beranda',
      reason: SAFE_ACCESS_DENIED_MESSAGES.ROUTE_UNAVAILABLE,
      shouldSavePending: false,
    };
  }

  const cfg = PORTAL_ROUTE_CONFIG[route];

  if (cfg.access === 'public') {
    return {
      allowed: true,
      status: 'allowed',
      httpStatus: 200,
      route,
      redirectTo: null,
      reason: '',
      shouldSavePending: false,
    };
  }

  if (!authReady) {
    return {
      allowed: false,
      status: 'loading',
      httpStatus: 200,
      route,
      redirectTo: null,
      reason: '',
      shouldSavePending: false,
    };
  }

  if (cfg.access === 'guest-only') {
    if (!isGuest) {
      return {
        allowed: false,
        status: 'redirect',
        httpStatus: 302,
        route,
        redirectTo: 'beranda',
        reason: '',
        shouldSavePending: false,
      };
    }
    if (
      cfg.featureFlag &&
      typeof isFiturAktif === 'function' &&
      !isFiturAktif(cfg.featureFlag)
    ) {
      return {
        allowed: false,
        status: 'denied',
        httpStatus: 403,
        route,
        redirectTo: cfg.featureFallbackRoute || 'login',
        reason: SAFE_ACCESS_DENIED_MESSAGES.ROUTE_UNAVAILABLE,
        shouldSavePending: false,
      };
    }
    return {
      allowed: true,
      status: 'allowed',
      httpStatus: 200,
      route,
      redirectTo: null,
      reason: '',
      shouldSavePending: false,
    };
  }

  if (cfg.access === 'auth') {
    if (isGuest) {
      return {
        allowed: false,
        status: 'denied',
        httpStatus: 401,
        route,
        redirectTo: 'login',
        reason: SAFE_ACCESS_DENIED_MESSAGES.AUTH_REQUIRED,
        shouldSavePending: true,
      };
    }
    return {
      allowed: true,
      status: 'allowed',
      httpStatus: 200,
      route,
      redirectTo: null,
      reason: '',
      shouldSavePending: false,
    };
  }

  if (cfg.access === 'admin-access') {
    if (isGuest) {
      return {
        allowed: false,
        status: 'denied',
        httpStatus: 401,
        route,
        redirectTo: 'beranda',
        reason: SAFE_ACCESS_DENIED_MESSAGES.ROUTE_UNAVAILABLE,
        shouldSavePending: false,
      };
    }
    if (adminAccessLoading) {
      return {
        allowed: false,
        status: 'loading',
        httpStatus: 200,
        route,
        redirectTo: null,
        reason: '',
        shouldSavePending: false,
      };
    }
    if (!hasAdminAccess) {
      return {
        allowed: false,
        status: 'forbidden',
        httpStatus: 403,
        route,
        redirectTo: null,
        reason: SAFE_ACCESS_DENIED_MESSAGES.FORBIDDEN,
        shouldSavePending: false,
      };
    }
    return {
      allowed: true,
      status: 'allowed',
      httpStatus: 200,
      route,
      redirectTo: null,
      reason: '',
      shouldSavePending: false,
    };
  }

  if (cfg.access === 'super-admin') {
    if (isGuest) {
      return {
        allowed: false,
        status: 'denied',
        httpStatus: 401,
        route,
        redirectTo: 'beranda',
        reason: SAFE_ACCESS_DENIED_MESSAGES.ROUTE_UNAVAILABLE,
        shouldSavePending: false,
      };
    }
    if (adminAccessLoading) {
      return {
        allowed: false,
        status: 'loading',
        httpStatus: 200,
        route,
        redirectTo: null,
        reason: '',
        shouldSavePending: false,
      };
    }
    if (!isSuperAdmin) {
      return {
        allowed: false,
        status: 'forbidden',
        httpStatus: 403,
        route,
        redirectTo: null,
        reason: SAFE_ACCESS_DENIED_MESSAGES.FORBIDDEN,
        shouldSavePending: false,
      };
    }
    return {
      allowed: true,
      status: 'allowed',
      httpStatus: 200,
      route,
      redirectTo: null,
      reason: '',
      shouldSavePending: false,
    };
  }

  return {
    allowed: false,
    status: 'denied',
    httpStatus: 404,
    route: 'beranda',
    redirectTo: 'beranda',
    reason: SAFE_ACCESS_DENIED_MESSAGES.ROUTE_UNAVAILABLE,
    shouldSavePending: false,
  };
}

/**
 * Menyimpan rute internal tujuan pasca-login (strict allowlist only, anti open-redirect).
 */
export function savePendingPostLoginRoute(rawRoute) {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  const resolved = sanitizeReturnRoute(rawRoute);
  if (!resolved) return;

  try {
    window.sessionStorage.setItem(
      PENDING_ROUTE_STORAGE_KEY,
      JSON.stringify({ route: resolved, ts: Date.now() })
    );
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
}

export function clearPendingPostLoginRoute() {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(PENDING_ROUTE_STORAGE_KEY);
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
}

export function consumePendingPostLoginRoute() {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_ROUTE_STORAGE_KEY);
    window.sessionStorage.removeItem(PENDING_ROUTE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = safeJsonParse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (Date.now() - Number(parsed.ts || 0) > PENDING_ROUTE_TTL_MS) return null;
    return sanitizeReturnRoute(parsed.route);
  } catch {
    return null;
  }
}

/**
 * Menyimpan & memulihkan ID thread forum tertunda pasca-login (untuk deep-link /forum?thread={id}).
 */
export function savePendingForumThreadId(rawThreadId) {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  const safeId = sanitizeThreadIdParam(rawThreadId);
  if (!safeId) return;
  try {
    window.sessionStorage.setItem(
      PENDING_THREAD_STORAGE_KEY,
      JSON.stringify({ threadId: safeId, ts: Date.now() })
    );
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
}

export function clearPendingForumThreadId() {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(PENDING_THREAD_STORAGE_KEY);
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
}

export function consumePendingForumThreadId() {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_THREAD_STORAGE_KEY);
    window.sessionStorage.removeItem(PENDING_THREAD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = safeJsonParse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (Date.now() - Number(parsed.ts || 0) > PENDING_ROUTE_TTL_MS) return null;
    return sanitizeThreadIdParam(parsed.threadId);
  } catch {
    return null;
  }
}

export function saveActiveSessionRoute(rawRoute) {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  const resolved = resolvePortalRouteId(rawRoute);
  if (!resolved) return;
  try {
    window.sessionStorage.setItem(ACTIVE_ROUTE_STORAGE_KEY, resolved);
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
}

export function readActiveSessionRoute() {
  if (typeof window === 'undefined' || !window.sessionStorage) return 'beranda';
  try {
    const raw = window.sessionStorage.getItem(ACTIVE_ROUTE_STORAGE_KEY);
    return resolvePortalRouteId(raw) || 'beranda';
  } catch {
    return 'beranda';
  }
}

export function clearActiveSessionRoute() {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(ACTIVE_ROUTE_STORAGE_KEY);
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
}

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

/* ==================== PWA 2.0: SERVICE WORKER BRIDGE, CACHE MANAGEMENT & OFFLINE DRAFT SYNC ==================== */

function postSwMessage(payload, { timeoutMs = 2500 } = {}) {
  if (
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !payload ||
    typeof payload !== 'object'
  ) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    let timerId = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timerId) window.clearTimeout(timerId);
      resolve(result);
    };

    timerId = window.setTimeout(() => finish(null), Math.max(400, Number(timeoutMs) || 2500));

    const sendToWorker = (worker) => {
      if (!worker || typeof worker.postMessage !== 'function') {
        finish(null);
        return;
      }
      try {
        if (typeof MessageChannel !== 'undefined') {
          const channel = new MessageChannel();
          channel.port1.onmessage = (event) => {
            try {
              channel.port1.close();
            } catch {
              // Abaikan error penutupan port
            }
            finish(event?.data ?? null);
          };
          worker.postMessage(payload, [channel.port2]);
        } else {
          worker.postMessage(payload);
          finish(null);
        }
      } catch {
        finish(null);
      }
    };

    if (navigator.serviceWorker.controller) {
      sendToWorker(navigator.serviceWorker.controller);
      return;
    }

    if (typeof navigator.serviceWorker.getRegistration === 'function') {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (reg?.active) {
            sendToWorker(reg.active);
          } else {
            finish(null);
          }
        })
        .catch(() => finish(null));
      return;
    }

    finish(null);
  });
}

/**
 * Mengirim instruksi penghapusan cache sensitif (/index.html & cache non-allowlist) ke Service Worker.
 */
export async function clearPortalSwUserCaches() {
  const res = await postSwMessage({ type: 'CLEAR_USER_CACHES' }, { timeoutMs: 1800 });
  return Boolean(res && res.cleared === true);
}

/**
 * Membaca ringkasan versi Service Worker & jumlah entri cache statis untuk menu Pengelolaan Cache PWA 2.0.
 */
export async function getPortalPwaCacheStats() {
  const swStats = await postSwMessage({ type: 'GET_CACHE_STATS' });
  if (swStats && typeof swStats === 'object') {
    return {
      supported: true,
      version: sanitizePlainText(String(swStats.version || ''), { maxLen: 24 }) || null,
      staticCache: sanitizePlainText(String(swStats.staticCache || ''), { maxLen: 64 }) || null,
      entryCount: Math.max(0, Number(swStats.entryCount) || 0),
      cacheCount: Math.max(0, Number(swStats.cacheCount) || 0),
    };
  }

  if (typeof window !== 'undefined' && window.caches) {
    try {
      const names = await window.caches.keys();
      let entryCount = 0;
      for (let i = 0; i < names.length; i += 1) {
        const cache = await window.caches.open(names[i]);
        const keys = await cache.keys();
        entryCount += keys.length;
      }
      return {
        supported: true,
        version: null,
        staticCache: names[0] || null,
        entryCount,
        cacheCount: names.length,
      };
    } catch {
      return { supported: false, version: null, staticCache: null, entryCount: 0, cacheCount: 0 };
    }
  }

  return { supported: false, version: null, staticCache: null, entryCount: 0, cacheCount: 0 };
}

/**
 * Membersihkan cache statis PWA secara aman (SW melakukan re-precache /offline.html otomatis).
 */
export async function clearPortalStaticPwaCache() {
  const swRes = await postSwMessage({ type: 'CLEAR_STATIC_CACHE' }, { timeoutMs: 4000 });
  if (swRes && typeof swRes === 'object' && swRes.cleared === true) {
    return {
      cleared: true,
      version: sanitizePlainText(String(swRes.version || ''), { maxLen: 24 }) || null,
    };
  }

  if (typeof window !== 'undefined' && window.caches) {
    try {
      const names = await window.caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith('sifp013-'))
          .map((name) => window.caches.delete(name))
      );
      return { cleared: true, version: null };
    } catch {
      return { cleared: false, version: null };
    }
  }

  return { cleared: false, version: null };
}

function getOfflineQueueKey(scope = 'guest') {
  const cleanScope =
    normalizeEmail(scope) ||
    sanitizePlainText(String(scope || ''), { maxLen: 48, preserveNewlines: false }) ||
    'guest';
  return `${OFFLINE_QUEUE_STORAGE_PREFIX}${cleanScope}`;
}

function sanitizeOfflineDraftItem(rawItem) {
  if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) return null;
  const clientId = sanitizePlainText(String(rawItem.clientId || ''), {
    maxLen: 80,
    preserveNewlines: false,
  });
  const kind = sanitizePlainText(String(rawItem.kind || ''), {
    maxLen: 40,
    preserveNewlines: false,
  });
  if (!clientId || !kind) return null;
  if (!rawItem.payload || typeof rawItem.payload !== 'object' || Array.isArray(rawItem.payload)) {
    return null;
  }

  let cleanPayload = null;
  try {
    cleanPayload = safeJsonParse(JSON.stringify(rawItem.payload));
  } catch {
    return null;
  }
  if (!cleanPayload || typeof cleanPayload !== 'object' || Array.isArray(cleanPayload)) {
    return null;
  }

  const createdAt = Number(rawItem.createdAt);
  const attempts = Number(rawItem.attempts);

  return {
    clientId,
    kind,
    payload: cleanPayload,
    createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : Date.now(),
    attempts: Number.isInteger(attempts) && attempts >= 0 ? Math.min(20, attempts) : 0,
    lastError: sanitizePlainText(String(rawItem.lastError || ''), {
      maxLen: 120,
      preserveNewlines: false,
    }),
  };
}

/**
 * Membaca antrean draf offline terenkripsi XOR milik scope pengguna tertentu.
 */
export function readOfflineDraftQueue(scope = 'guest') {
  const raw = readSecureStorageJson(getOfflineQueueKey(scope), []);
  if (!Array.isArray(raw)) return [];
  return raw.map(sanitizeOfflineDraftItem).filter(Boolean).slice(0, MAX_OFFLINE_QUEUE_ITEMS);
}

/**
 * Menambahkan draf ke antrean sinkronisasi offline (terdeduplikasi berdasarkan clientId).
 */
export function enqueueOfflineDraft(scope = 'guest', draft = {}) {
  const queueKey = getOfflineQueueKey(scope);
  const fallbackId =
    typeof window !== 'undefined' && typeof window.crypto?.randomUUID === 'function'
      ? window.crypto.randomUUID()
      : `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const cleanItem = sanitizeOfflineDraftItem({
    clientId: draft?.clientId || fallbackId,
    kind: draft?.kind || 'draft',
    payload: draft?.payload,
    createdAt: Date.now(),
    attempts: 0,
    lastError: '',
  });

  if (!cleanItem) {
    return { queued: false, item: null, count: readOfflineDraftQueue(scope).length };
  }

  const prev = readOfflineDraftQueue(scope).filter(
    (entry) => entry.clientId !== cleanItem.clientId
  );
  const next = [...prev, cleanItem].slice(-MAX_OFFLINE_QUEUE_ITEMS);
  writeSecureStorageJson(queueKey, next);
  return { queued: true, item: cleanItem, count: next.length };
}

/**
 * Menghapus 1 entri draf dari antrean offline berdasarkan clientId.
 */
export function removeOfflineDraft(scope = 'guest', clientId = '') {
  const targetId = sanitizePlainText(String(clientId || ''), {
    maxLen: 80,
    preserveNewlines: false,
  });
  const queueKey = getOfflineQueueKey(scope);
  const prev = readOfflineDraftQueue(scope);
  if (!targetId) return prev;
  const next = prev.filter((entry) => entry.clientId !== targetId);
  if (next.length === 0) {
    removeStorageKey(queueKey);
  } else {
    writeSecureStorageJson(queueKey, next);
  }
  return next;
}

/**
 * Mengirim ulang antrean draf offline secara sekuensial saat kembali online
 * dengan lock anti double-submit dan guard agar wipe logout tidak tertimpa.
 */
export async function flushOfflineDraftQueue(
  scope = 'guest',
  submitterFn,
  { maxAttempts = 3 } = {}
) {
  const queueKey = getOfflineQueueKey(scope);
  if (
    typeof submitterFn !== 'function' ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)
  ) {
    return {
      skipped: true,
      synced: 0,
      failed: 0,
      remaining: readOfflineDraftQueue(scope).length,
    };
  }

  if (flushingOfflineScopes.has(queueKey)) {
    return {
      skipped: true,
      synced: 0,
      failed: 0,
      remaining: readOfflineDraftQueue(scope).length,
    };
  }

  const snapshot = readOfflineDraftQueue(scope);
  if (snapshot.length === 0) {
    return { skipped: false, synced: 0, failed: 0, remaining: 0 };
  }

  flushingOfflineScopes.add(queueKey);
  const safeMaxAttempts = Math.max(1, Math.min(10, Number(maxAttempts) || 3));
  let synced = 0;
  let failed = 0;

  try {
    for (let i = 0; i < snapshot.length; i += 1) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) break;

      const item = snapshot[i];
      if (item.attempts >= safeMaxAttempts) {
        failed += 1;
        continue;
      }

      try {
        const res = await submitterFn(item);
        const ok = res === true || (res && typeof res === 'object' && res.ok === true);
        if (ok) {
          synced += 1;
          removeOfflineDraft(scope, item.clientId);
        } else {
          failed += 1;
          const live = readOfflineDraftQueue(scope);
          const idx = live.findIndex((entry) => entry.clientId === item.clientId);
          if (idx !== -1) {
            live[idx] = {
              ...live[idx],
              attempts: live[idx].attempts + 1,
              lastError: sanitizePlainText(String(res?.error || 'Sinkronisasi ditolak.'), {
                maxLen: 120,
                preserveNewlines: false,
              }),
            };
            writeSecureStorageJson(queueKey, live);
          }
        }
      } catch (err) {
        failed += 1;
        const live = readOfflineDraftQueue(scope);
        const idx = live.findIndex((entry) => entry.clientId === item.clientId);
        if (idx !== -1) {
          live[idx] = {
            ...live[idx],
            attempts: live[idx].attempts + 1,
            lastError: sanitizePlainText(String(err?.message || 'Gangguan jaringan.'), {
              maxLen: 120,
              preserveNewlines: false,
            }),
          };
          writeSecureStorageJson(queueKey, live);
        }
      }
    }

    return {
      skipped: false,
      synced,
      failed,
      remaining: readOfflineDraftQueue(scope).length,
    };
  } finally {
    flushingOfflineScopes.delete(queueKey);
  }
}

/**
 * Menghapus seluruh cache lokal, antrean draf offline, badge aplikasi & cache privat SW
 * saat sesi berakhir (logout / ganti akun), sambil mempertahankan preferensi antarmuka
 * perangkat non-PII (haptic, density, UI prefs & cooldown PWA).
 */
export function clearPortalSensitiveStorage() {
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (
        k &&
        !PRESERVED_UI_PREF_KEYS.has(k) &&
        SENSITIVE_CACHE_PREFIXES.some((prefix) => k.startsWith(prefix))
      ) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => window.localStorage.removeItem(k));

    if (window.sessionStorage) {
      const sessionKeys = [];
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const sk = window.sessionStorage.key(i);
        if (sk && sk.startsWith('sifp013_forum_draft_')) {
          sessionKeys.push(sk);
        }
      }
      sessionKeys.forEach((sk) => window.sessionStorage.removeItem(sk));
    }

    clearPendingPostLoginRoute();
    clearPendingForumThreadId();
    clearActiveSessionRoute();

    if (typeof navigator !== 'undefined' && typeof navigator.clearAppBadge === 'function') {
      navigator.clearAppBadge().catch(() => {});
    }

    void clearPortalSwUserCaches();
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
 * Normalisasi format Kode Aktivasi sekali pakai (XXXX-XXXX).
 */
export function sanitizeActivationCode(rawCode) {
  const clean = stripControlChars(rawCode, false)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  if (clean.length > 4) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

export function isValidActivationCodeFormat(rawCode) {
  const clean = sanitizeActivationCode(rawCode).replace('-', '');
  return clean.length >= 6 && clean.length <= 8;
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
export function sanitizeHttpUrl(
  rawUrl,
  { autoProtocol = false, httpsOnly = false } = {}
) {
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
    const allowedProtocol = httpsOnly
      ? parsed.protocol === 'https:'
      : parsed.protocol === 'http:' || parsed.protocol === 'https:';
    if (!allowedProtocol) {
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
 * CDN terpercaya (i.ibb.co / i.ibb.co.com) atau domain resmi portal, serta URL blob: satu-origin.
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

/* ==================== ENGINE WIB, PENGUMUMAN, NOTICE, KALENDER & JADWAL AUTO-LIBUR ==================== */

/**
 * Mengambil informasi tanggal & jam WIB (Asia/Jakarta) secara deterministik lintas zona waktu perangkat.
 */
export function getWibDateInfo(nowMs = Date.now()) {
  const safeMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const dateObj = new Date(safeMs);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(dateObj);

    const year = parts.find((p) => p.type === 'year')?.value || '1970';
    const month = parts.find((p) => p.type === 'month')?.value || '01';
    const day = parts.find((p) => p.type === 'day')?.value || '01';
    const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0);
    const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);

    return {
      isoDate: `${year}-${month}-${day}`,
      hour,
      minute,
      nowMinutes: hour * 60 + minute,
      timestamp: safeMs,
    };
  } catch {
    const isoDate = dateObj.toISOString().slice(0, 10);
    const hour = dateObj.getHours();
    const minute = dateObj.getMinutes();
    return {
      isoDate,
      hour,
      minute,
      nowMinutes: hour * 60 + minute,
      timestamp: safeMs,
    };
  }
}

function getAnnouncementReadKey(scope = 'guest') {
  const cleanScope = normalizeEmail(scope) || sanitizePlainText(scope, { maxLen: 48 }) || 'guest';
  return `sifp013_ann_read_${cleanScope}`;
}

export function readReadAnnouncementIds(scope = 'guest') {
  const raw = readStorageJson(getAnnouncementReadKey(scope), []);
  if (!Array.isArray(raw)) return [];
  return raw.map((id) => String(id || '').trim()).filter(Boolean).slice(0, 100);
}

export function markAnnouncementRead(announcementId, scope = 'guest') {
  const cleanId = String(announcementId || '').trim();
  if (!cleanId) return [];
  const prev = readReadAnnouncementIds(scope);
  if (prev.includes(cleanId)) return prev;
  const next = [cleanId, ...prev].slice(0, 100);
  writeStorageJson(getAnnouncementReadKey(scope), next);
  return next;
}

/**
 * Normalisasi struktur JSONB public.pengaturan (id = 'kalender_akademik').
 */
export function normalizeKalenderAkademikConfig(rawData) {
  const src =
    rawData && typeof rawData === 'object' && !Array.isArray(rawData) ? rawData : {};

  const popups = (Array.isArray(src.popups) ? src.popups : [])
    .filter((p) => p && typeof p === 'object' && !Array.isArray(p))
    .map((p, idx) => ({
      id: sanitizePlainText(String(p.id || `notice-${idx + 1}`), { maxLen: 64 }),
      tipe: p.tipe === 'modal' ? 'modal' : 'strip',
      prioritas: ['Penting', 'Akademik', 'Info'].includes(p.prioritas) ? p.prioritas : 'Info',
      judul: sanitizePlainText(p.judul || '', { maxLen: 140 }),
      isi: sanitizePlainText(p.isi || '', { maxLen: 450, preserveNewlines: true }),
      mulai: String(p.mulai || '').trim(),
      selesai: String(p.selesai || '').trim(),
      link: sanitizeHttpUrl(p.link || '', { httpsOnly: true }) || '',
      linkLabel: sanitizePlainText(p.linkLabel || 'Buka Tautan', { maxLen: 40 }),
    }))
    .filter((p) => p.id && p.judul);

  const agenda = (Array.isArray(src.agenda) ? src.agenda : [])
    .filter((a) => a && typeof a === 'object' && !Array.isArray(a))
    .map((a, idx) => ({
      id: sanitizePlainText(String(a.id || `agenda-${idx + 1}`), { maxLen: 64 }),
      semester: Number.isInteger(Number(a.semester)) ? Number(a.semester) : null,
      judul: sanitizePlainText(a.judul || '', { maxLen: 120 }),
      kategori: sanitizePlainText(a.kategori || 'Akademik', { maxLen: 32 }),
      mulai: ISO_DATE_ONLY_RE.test(String(a.mulai || '').trim())
        ? String(a.mulai).trim()
        : '',
      selesai: ISO_DATE_ONLY_RE.test(String(a.selesai || '').trim())
        ? String(a.selesai).trim()
        : '',
    }))
    .filter((a) => a.judul && a.mulai)
    .sort((a, b) => a.mulai.localeCompare(b.mulai));

  return {
    tahun_ajaran: sanitizePlainText(src.tahun_ajaran || '', { maxLen: 24 }),
    popups,
    agenda,
  };
}

/**
 * Menyaring Time-Bounded Notice yang aktif pada timestamp WIB saat ini.
 */
export function getActiveTimeBoundedNotices(kalenderConfig, nowMs = Date.now()) {
  const cfg = normalizeKalenderAkademikConfig(kalenderConfig);
  return cfg.popups.filter((n) => {
    const startTs = n.mulai ? new Date(n.mulai).getTime() : 0;
    const endTs = n.selesai ? new Date(n.selesai).getTime() : Number.POSITIVE_INFINITY;
    if (Number.isNaN(startTs) || Number.isNaN(endTs)) return false;
    return nowMs >= startTs && nowMs <= endTs;
  });
}

export function isNoticeDismissed(noticeId, nowMs = Date.now()) {
  const id = String(noticeId || '').trim();
  if (!id) return false;
  const map = readStorageJson(NOTICE_DISMISS_STORAGE_KEY, {});
  if (!map || typeof map !== 'object' || Array.isArray(map)) return false;
  const entry = map[id];
  if (!entry) return false;
  if (entry.mode === 'ack') return true;
  if (entry.mode === 'tomorrow' && typeof entry.wibDate === 'string') {
    const todayWib = getWibDateInfo(nowMs).isoDate;
    return entry.wibDate === todayWib;
  }
  return false;
}

export function dismissNotice(noticeId, mode = 'ack', nowMs = Date.now()) {
  const id = String(noticeId || '').trim();
  if (!id) return;
  const prev = readStorageJson(NOTICE_DISMISS_STORAGE_KEY, {});
  const next = prev && typeof prev === 'object' && !Array.isArray(prev) ? { ...prev } : {};
  next[id] = {
    mode: mode === 'tomorrow' ? 'tomorrow' : 'ack',
    wibDate: getWibDateInfo(nowMs).isoDate,
    ts: nowMs,
  };
  writeStorageJson(NOTICE_DISMISS_STORAGE_KEY, next);
}

/**
 * Menghitung status milestone Kalender Akademik (Berlangsung / H-X / Selesai) berbasis WIB.
 */
export function getUpcomingAcademicMilestones(
  kalenderConfig,
  semester = null,
  nowMs = Date.now()
) {
  const cfg = normalizeKalenderAkademikConfig(kalenderConfig);
  const todayWib = getWibDateInfo(nowMs).isoDate;
  const todayMs = new Date(`${todayWib}T00:00:00+07:00`).getTime();

  return cfg.agenda
    .filter((a) => !semester || a.semester === null || Number(a.semester) === Number(semester))
    .map((a) => {
      const endDate = a.selesai || a.mulai;
      const startMs = new Date(`${a.mulai}T00:00:00+07:00`).getTime();
      const endMs = new Date(`${endDate}T23:59:59+07:00`).getTime();

      let status = 'upcoming';
      let statusLabel = '';
      let daysLeft = Math.ceil((startMs - todayMs) / 86400000);

      if (todayMs > endMs) {
        status = 'ended';
        statusLabel = 'Selesai';
        daysLeft = -1;
      } else if (todayMs >= startMs && todayMs <= endMs) {
        status = 'live';
        statusLabel = 'Berlangsung';
        daysLeft = 0;
      } else {
        status = 'upcoming';
        statusLabel = daysLeft === 1 ? 'Besok' : `H-${daysLeft}`;
      }

      return { ...a, endDate, status, statusLabel, daysLeft };
    });
}

/**
 * Normalisasi struktur lanjutan public.pengaturan (id = 'semester_jadwal')
 * dengan dukungan penuh periode semester & kalender hari libur nasional/kampus.
 */
export function normalizeSemesterJadwalConfig(rawData) {
  const src =
    rawData && typeof rawData === 'object' && !Array.isArray(rawData) ? rawData : {};

  const rawList = Array.isArray(src.list) ? src.list : [1, 2, 3, PORTAL_IDENTITY.activeSemester];
  const list = Array.from(
    new Set(
      rawList
        .map(Number)
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 14)
    )
  ).sort((a, b) => a - b);
  const safeList = list.length > 0 ? list : [1, 2, 3, PORTAL_IDENTITY.activeSemester];
  const aktif =
    Number(src.aktif) && safeList.includes(Number(src.aktif))
      ? Number(src.aktif)
      : safeList[safeList.length - 1] || PORTAL_IDENTITY.activeSemester;

  const periode = {};
  if (src.periode && typeof src.periode === 'object' && !Array.isArray(src.periode)) {
    Object.entries(src.periode).forEach(([smtKey, val]) => {
      if (!val || typeof val !== 'object' || Array.isArray(val)) return;
      const numKey = String(Number(smtKey));
      if (!numKey || numKey === 'NaN') return;
      periode[numKey] = {
        mulai: ISO_DATE_ONLY_RE.test(String(val.mulai || '').trim())
          ? String(val.mulai).trim()
          : '',
        selesai: ISO_DATE_ONLY_RE.test(String(val.selesai || '').trim())
          ? String(val.selesai).trim()
          : '',
        mulai_berikutnya: ISO_DATE_ONLY_RE.test(String(val.mulai_berikutnya || '').trim())
          ? String(val.mulai_berikutnya).trim()
          : '',
        mode_override: ['auto', 'active', 'holiday'].includes(val.mode_override)
          ? val.mode_override
          : 'auto',
        pesan_libur: sanitizePlainText(val.pesan_libur || '', { maxLen: 140 }),
      };
    });
  }

  const hari_libur = (Array.isArray(src.hari_libur) ? src.hari_libur : [])
    .filter((h) => h && typeof h === 'object' && !Array.isArray(h))
    .map((h) => ({
      tanggal: ISO_DATE_ONLY_RE.test(String(h.tanggal || '').trim())
        ? String(h.tanggal).trim()
        : '',
      keterangan: sanitizePlainText(h.keterangan || 'Hari Libur', { maxLen: 100 }),
    }))
    .filter((h) => h.tanggal)
    .sort((a, b) => a.tanggal.localeCompare(b.tanggal));

  return { list: safeList, aktif, periode, hari_libur };
}

/**
 * Mengevaluasi apakah semester atau tanggal hari ini berada pada Mode Libur Otomatis
 * (Holiday Override tanggal merah atau melewati tanggal selesai periode semester).
 */
export function evaluateSemesterLifecycle(semesterConfig, semester = null, nowMs = Date.now()) {
  const cfg = normalizeSemesterJadwalConfig(semesterConfig);
  const targetSmt = Number(semester) || cfg.aktif;
  const todayWib = getWibDateInfo(nowMs).isoDate;

  const holidayToday = cfg.hari_libur.find((h) => h.tanggal === todayWib) || null;
  if (holidayToday) {
    return {
      isHolidayMode: true,
      reason: 'holiday_override',
      label: `Libur · ${holidayToday.keterangan}`,
      detail: holidayToday.keterangan,
      nextStartDate: '',
    };
  }

  const p = cfg.periode[String(targetSmt)] || null;
  if (!p) {
    return {
      isHolidayMode: false,
      reason: 'active',
      label: '',
      detail: '',
      nextStartDate: '',
    };
  }

  if (p.mode_override === 'active') {
    return {
      isHolidayMode: false,
      reason: 'active',
      label: '',
      detail: '',
      nextStartDate: p.mulai_berikutnya || '',
    };
  }

  const isForcedHoliday = p.mode_override === 'holiday';
  const isBeforeStart = Boolean(p.mulai && todayWib < p.mulai);
  const isAfterEnd = Boolean(p.selesai && todayWib > p.selesai);

  if (isForcedHoliday || isBeforeStart || isAfterEnd) {
    const defaultMsg = `Masa Libur Semester ${targetSmt}`;
    return {
      isHolidayMode: true,
      reason: isForcedHoliday ? 'manual_holiday' : isAfterEnd ? 'semester_ended' : 'before_start',
      label: p.pesan_libur || defaultMsg,
      detail: p.mulai_berikutnya
        ? `Perkuliahan dimulai kembali ${formatTanggalIndo(`${p.mulai_berikutnya}T00:00:00+07:00`)}`
        : '',
      nextStartDate: p.mulai_berikutnya || '',
    };
  }

  return {
    isHolidayMode: false,
    reason: 'active',
    label: '',
    detail: '',
    nextStartDate: p.mulai_berikutnya || '',
  };
}

/**
 * Resolusi status kelas efektif dengan dukungan Auto-Reset saat tanggal sementara berakhir.
 */
export function resolveEffectiveJadwalStatus(item, nowMs = Date.now()) {
  const rawStatus = sanitizePlainText(item?.status_kelas || 'Offline', { maxLen: 24 }) || 'Offline';
  if (rawStatus === 'Offline') return 'Offline';

  const untilRaw = String(item?.status_berlaku_sampai || '').trim();
  if (!untilRaw) return rawStatus;

  const todayWib = getWibDateInfo(nowMs).isoDate;
  if (ISO_DATE_ONLY_RE.test(untilRaw) && todayWib > untilRaw) {
    return 'Offline';
  }
  const untilTs = new Date(untilRaw).getTime();
  if (!Number.isNaN(untilTs) && nowMs > untilTs) {
    return 'Offline';
  }
  return rawStatus;
}