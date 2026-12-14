import { createClient } from '@supabase/supabase-js';
import { isCurrentOriginTrusted } from '../utils/portalUtils';

const STORAGE_KEY = 'sifp013-supabase-auth';
const FALLBACK_URL = 'https://unconfigured.supabase.co';
const FALLBACK_KEY = 'unconfigured-anon-key';
const RESTRICTED_KEY_PREFIXES = ['sb_secret_', 'sbp_'];
const RESTRICTED_JWT_ROLES = new Set(['service_role', 'supabase_admin']);

const memoryStorageFallback = new Map();

function isDevRuntime() {
  return Boolean(import.meta.env?.DEV);
}

function getBrowserLocalStorage() {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

// Penyimpanan sesi host-only (localStorage terisolasi ketat per-origin, tidak bocor ke subdomain lain)
const safeAuthStorage = {
  getItem(key) {
    const storageKey = String(key);
    const storage = getBrowserLocalStorage();
    if (storage) {
      try {
        const persisted = storage.getItem(storageKey);
        if (persisted !== null) {
          return persisted;
        }
      } catch {
        // Lanjut ke fallback memori
      }
    }
    return memoryStorageFallback.get(storageKey) ?? null;
  },
  setItem(key, value) {
    const storageKey = String(key);
    const serialized = String(value);
    const storage = getBrowserLocalStorage();
    if (storage) {
      try {
        storage.setItem(storageKey, serialized);
        memoryStorageFallback.delete(storageKey);
        return;
      } catch {
        // Fallback ke memori bila kuota penuh atau mode privat memblokir storage
      }
    }
    memoryStorageFallback.set(storageKey, serialized);
  },
  removeItem(key) {
    const storageKey = String(key);
    memoryStorageFallback.delete(storageKey);
    const storage = getBrowserLocalStorage();
    if (storage) {
      try {
        storage.removeItem(storageKey);
      } catch {
        // Abaikan error storage
      }
    }
  },
};

function isValidSupabaseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (!parsed.hostname || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:') {
      return host.endsWith('.supabase.co') && host.length > '.supabase.co'.length;
    }
    return (
      isDevRuntime() &&
      parsed.protocol === 'http:' &&
      (host === 'localhost' || host === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

function decodeJwtPayload(token) {
  const parts = token.split('.');
  if (parts.length !== 3 || typeof atob !== 'function') return null;

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

function isExposedSecretKey(rawKey) {
  if (!rawKey || typeof rawKey !== 'string') return false;
  const trimmed = rawKey.trim();
  const lower = trimmed.toLowerCase();

  if (RESTRICTED_KEY_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return true;
  }

  const payload = decodeJwtPayload(trimmed);
  const role = String(payload?.role || '').trim().toLowerCase();
  return RESTRICTED_JWT_ROLES.has(role);
}

const rawEnvUrl = String(import.meta.env?.VITE_SUPABASE_URL || '')
  .trim()
  .replace(/\/+$/, '');
const rawEnvAnonKey = String(import.meta.env?.VITE_SUPABASE_ANON_KEY || '').trim();

const validUrl = isValidSupabaseUrl(rawEnvUrl);
const validPublicKey = Boolean(rawEnvAnonKey) && !isExposedSecretKey(rawEnvAnonKey);

export const isSupabaseConfigured = validUrl && validPublicKey;
export const isAuthOriginTrusted = typeof window === 'undefined' ? true : isCurrentOriginTrusted();

const activeUrl = isSupabaseConfigured ? rawEnvUrl : FALLBACK_URL;
const activeKey = isSupabaseConfigured ? rawEnvAnonKey : FALLBACK_KEY;

export const supabase = createClient(activeUrl, activeKey, {
  auth: {
    flowType: 'pkce',
    persistSession: isSupabaseConfigured && isAuthOriginTrusted,
    autoRefreshToken: isSupabaseConfigured && isAuthOriginTrusted,
    detectSessionInUrl: isSupabaseConfigured && isAuthOriginTrusted,
    storageKey: STORAGE_KEY,
    storage: safeAuthStorage,
  },
  realtime: {
    params: {
      eventsPerSecond: 10,
    },
  },
  global: {
    headers: {
      'X-Client-Info': 'portal-sifp013-web',
    },
  },
});

/**
 * Memeriksa apakah objek user Supabase Auth telah menyelesaikan konfirmasi email (Lapis 2).
 */
export function isEmailConfirmedUser(user) {
  if (!user || typeof user !== 'object') return false;
  return Boolean(user.email_confirmed_at || user.confirmed_at);
}

/**
 * Memverifikasi sesi aktif langsung ke server Supabase Auth beserta status konfirmasi emailnya.
 */
export async function getVerifiedAuthState() {
  if (!isSupabaseConfigured || !isAuthOriginTrusted) {
    return { user: null, isConfirmed: false, error: new Error('Auth tidak tersedia.') };
  }
  try {
    const { data, error } = await supabase.auth.getUser();
    const user = data?.user || null;
    if (error || !user) {
      return { user: null, isConfirmed: false, error: error || null };
    }
    return {
      user,
      isConfirmed: isEmailConfirmedUser(user),
      error: null,
    };
  } catch (err) {
    return { user: null, isConfirmed: false, error: err };
  }
}