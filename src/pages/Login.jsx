import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { isAuthOriginTrusted, isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  PORTAL_EVENTS,
  emitPortalEvent,
  getSafeAuthRedirectUrl,
  maskEmail,
  normalizeEmail,
  readSecureStorageJson,
  removeStorageKey,
  sanitizePlainText,
  writeSecureStorageJson,
} from '../utils/portalUtils';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  Eye,
  EyeOff,
  Hash,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  Mail,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  User,
  UserPlus,
} from 'lucide-react';

const ADMIN_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);
const ROSTER_CACHE_KEY = 'sifp013_mhs_roster_v5';
const ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v4';
const REMEMBER_USER_KEY = 'sifp013_remembered_user_v1';
const AUTH_THROTTLE_KEY = 'sifp013_login_throttle_v3';

const MAX_LOGIN_ATTEMPTS = 5;
const MAX_CLAIM_ATTEMPTS = 5;
const BASE_LOCK_SECONDS = 30;
const RESET_COOLDOWN_SECONDS = 60;
const RESEND_OTP_COOLDOWN_SECONDS = 60;

// Tanpa karakter '%' untuk mencegah wildcard pada filter ilike PostgREST
const SAFE_EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const SAFE_USERNAME_RE = /^[a-z0-9_.-]{3,25}$/;
const SAFE_IDENTIFIER_RE = /^[a-z0-9_.-]{2,30}$/;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'sifp013',
  'moderator',
  'root',
  'system',
]);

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
]);

function normalizeText(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function normalizeNim(val) {
  return String(val || '')
    .replace(/\D+/g, '')
    .slice(0, 16)
    .trim();
}

function formatActivationCodeInput(val) {
  const clean = String(val || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  if (clean.length > 4) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

function sanitizeIdentifier(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9@._+-]/g, '');
}

function readRememberedUser() {
  const secureVal = readSecureStorageJson(REMEMBER_USER_KEY, null);
  if (typeof secureVal === 'string') {
    return sanitizePlainText(secureVal, { maxLen: 80 });
  }
  if (secureVal && typeof secureVal === 'object' && typeof secureVal.id === 'string') {
    return sanitizePlainText(secureVal.id, { maxLen: 80 });
  }
  try {
    const legacy = localStorage.getItem(REMEMBER_USER_KEY);
    if (legacy && !legacy.startsWith('{')) {
      return sanitizePlainText(legacy, { maxLen: 80 });
    }
  } catch {
    // Abaikan jika storage dibatasi
  }
  return '';
}

function writeRememberedUser(val) {
  const clean = sanitizePlainText(val || '', { maxLen: 80 });
  if (!clean) {
    removeStorageKey(REMEMBER_USER_KEY);
    return;
  }
  writeSecureStorageJson(REMEMBER_USER_KEY, { id: clean });
}

function readThrottle() {
  const empty = {
    fails: 0,
    lockCycles: 0,
    lockUntil: 0,
    claimFails: 0,
    claimLockUntil: 0,
    resetUntil: 0,
    resendUntil: 0,
  };
  if (typeof sessionStorage === 'undefined') return empty;
  try {
    const rawStr = sessionStorage.getItem(AUTH_THROTTLE_KEY);
    if (!rawStr) return empty;
    const raw = JSON.parse(rawStr, (key, value) =>
      FORBIDDEN_JSON_KEYS.has(key) ? undefined : value
    );
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return {
        fails: Number(raw.fails) || 0,
        lockCycles: Number(raw.lockCycles) || 0,
        lockUntil: Number(raw.lockUntil) || 0,
        claimFails: Number(raw.claimFails) || 0,
        claimLockUntil: Number(raw.claimLockUntil) || 0,
        resetUntil: Number(raw.resetUntil) || 0,
        resendUntil: Number(raw.resendUntil) || 0,
      };
    }
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
  return empty;
}

function writeThrottle(next) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(AUTH_THROTTLE_KEY, JSON.stringify(next));
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
}

function suggestUsernameFromName(nama) {
  const words = normalizeText(nama)
    .split(' ')
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);

  const first = (words[0] || '').slice(0, 14);
  if (!first || first.length < 3) return '';
  if (!RESERVED_USERNAMES.has(first)) {
    if (words[1]) {
      return `${first}.${words[1].slice(0, 8)}`.slice(0, 22);
    }
    return first;
  }
  return `${first}13`;
}

function evaluatePasswordPolicy(pwd, context = {}) {
  const checks = {
    minLen: pwd.length >= 8,
    hasLetter: /[A-Za-z]/.test(pwd),
    hasNumber: /\d/.test(pwd),
    hasSymbolOrUpper: /[A-Z]/.test(pwd) && /[^A-Za-z0-9]/.test(pwd),
  };

  if (!pwd) return null;

  const lower = pwd.toLowerCase();
  const cleanNim = normalizeNim(context.nim || '');
  const cleanUser = String(context.username || '').trim().toLowerCase();

  if (WEAK_PASSWORDS.has(lower)) {
    return {
      valid: false,
      label: 'Terlalu umum',
      widthCls: 'w-1/3',
      barCls: 'bg-[#E11D48] dark:bg-[#FB7185]',
      textCls: 'text-[#E11D48] dark:text-[#FB7185]',
      checks,
    };
  }

  const containsIdentity =
    (cleanNim.length >= 4 && lower.includes(cleanNim)) ||
    (cleanUser.length >= 4 && lower.includes(cleanUser));

  if (containsIdentity) {
    return {
      valid: false,
      label: 'Hindari NIM/username',
      widthCls: 'w-1/3',
      barCls: 'bg-[#E11D48] dark:bg-[#FB7185]',
      textCls: 'text-[#E11D48] dark:text-[#FB7185]',
      checks,
    };
  }

  const baseValid = checks.minLen && checks.hasLetter && checks.hasNumber;
  let score = 0;
  if (checks.minLen) score += 1;
  if (checks.hasLetter && checks.hasNumber) score += 1;
  if (pwd.length >= 10) score += 1;
  if (checks.hasSymbolOrUpper) score += 1;

  if (!baseValid || score <= 1) {
    return {
      valid: false,
      label: 'Lemah',
      widthCls: 'w-1/3',
      barCls: 'bg-[#E11D48] dark:bg-[#FB7185]',
      textCls: 'text-[#E11D48] dark:text-[#FB7185]',
      checks,
    };
  }
  if (score <= 2) {
    return {
      valid: true,
      label: 'Sedang',
      widthCls: 'w-2/3',
      barCls: 'bg-[#D97706] dark:bg-[#FBBF24]',
      textCls: 'text-[#D97706] dark:text-[#FBBF24]',
      checks,
    };
  }
  return {
    valid: true,
    label: 'Kuat',
    widthCls: 'w-full',
    barCls: 'bg-[#059669] dark:bg-[#34D399]',
    textCls: 'text-[#059669] dark:text-[#34D399]',
    checks,
  };
}

function mapSafeAuthError(err, fallbackMsg) {
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('already registered') || msg.includes('already exists')) {
    return 'Email sudah terdaftar. Silakan masuk atau verifikasi email Anda.';
  }
  if (msg.includes('email not confirmed')) {
    return 'Email belum diverifikasi. Cek kotak masuk atau kirim ulang kode.';
  }
  if (msg.includes('token has expired') || msg.includes('otp') || msg.includes('invalid token')) {
    return 'Kode OTP salah atau kedaluwarsa.';
  }
  if (msg.includes('rate limit') || msg.includes('too many') || msg.includes('over_email')) {
    return 'Terlalu banyak permintaan. Coba beberapa saat lagi.';
  }
  if (msg.includes('weak password') || msg.includes('password should be')) {
    return 'Kata sandi belum memenuhi syarat keamanan.';
  }
  if (msg.includes('network') || msg.includes('fetch')) {
    return 'Koneksi bermasalah. Coba lagi.';
  }
  return fallbackMsg;
}

export default function Login({ initialMode = 'login', onModeChange, onLoginSuccess }) {
  const loginIdFieldId = useId();
  const loginPwdFieldId = useId();
  const claimNimFieldId = useId();
  const claimCodeFieldId = useId();
  const regUserFieldId = useId();
  const regEmailFieldId = useId();
  const regPwdFieldId = useId();
  const regConfirmFieldId = useId();
  const otpFieldId = useId();

  const isInitialRegister =
    initialMode === 'register' || initialMode === 'register-eksternal';

  const [mode, setMode] = useState(isInitialRegister ? 'register' : 'login');

  // State Login & Rate Limit Persisten
  const [identifier, setIdentifier] = useState(() => readRememberedUser());
  const [rememberUser, setRememberUser] = useState(() => Boolean(readRememberedUser()));
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [loginLockSeconds, setLoginLockSeconds] = useState(0);
  const [claimLockSeconds, setClaimLockSeconds] = useState(0);
  const [resetCooldown, setResetCooldown] = useState(0);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [unconfirmedEmail, setUnconfirmedEmail] = useState('');

  // State Wizard Klaim Akun 2 Lapis
  // step 1: Cek NIM + Kode Aktivasi
  // step 2: Buat Akun (Username, Email, Sandi)
  // step 3: Verifikasi OTP / Link Email + RPC claim_mahasiswa_account
  const [claimStep, setClaimStep] = useState(1);
  const [claimNim, setClaimNim] = useState('');
  const [claimCode, setClaimCode] = useState('');
  const [verifiedStudent, setVerifiedStudent] = useState(null);

  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);

  const [otpToken, setOtpToken] = useState('');

  const [loading, setLoading] = useState(false);
  const [resettingPwd, setResettingPwd] = useState(false);
  const [resendingOtp, setResendingOtp] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const submittingRef = useRef(false);
  const otpInputRef = useRef(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (initialMode === 'register' || initialMode === 'register-eksternal') {
      setMode('register');
    } else {
      setMode('login');
    }
    setErrorMsg('');
  }, [initialMode]);

  useEffect(() => {
    const syncTimers = () => {
      const { lockUntil, claimLockUntil, resetUntil, resendUntil } = readThrottle();
      const now = Date.now();
      setLoginLockSeconds(Math.max(0, Math.ceil((lockUntil - now) / 1000)));
      setClaimLockSeconds(Math.max(0, Math.ceil((claimLockUntil - now) / 1000)));
      setResetCooldown(Math.max(0, Math.ceil((resetUntil - now) / 1000)));
      setResendCooldown(Math.max(0, Math.ceil((resendUntil - now) / 1000)));
    };
    syncTimers();
    const timer = window.setInterval(syncTimers, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (mode === 'register' && claimStep === 3) {
      const focusTimer = window.setTimeout(() => otpInputRef.current?.focus(), 60);
      return () => window.clearTimeout(focusTimer);
    }
    return undefined;
  }, [mode, claimStep]);

  const usernameStatus = useMemo(() => {
    const clean = regUsername.trim().toLowerCase();
    if (!clean) return null;
    if (!SAFE_USERNAME_RE.test(clean)) {
      return { ok: false, text: '3–25 karakter (a-z, 0-9, . _ -)' };
    }
    if (RESERVED_USERNAMES.has(clean)) {
      return { ok: false, text: `@${clean} tidak tersedia` };
    }
    return { ok: true, text: `@${clean} valid` };
  }, [regUsername]);

  const emailStatus = useMemo(() => {
    const clean = normalizeEmail(regEmail);
    if (!clean) return null;
    if (!SAFE_EMAIL_RE.test(clean)) {
      return { ok: false, text: 'Format email tidak valid' };
    }
    if (clean === ADMIN_EMAIL) {
      return { ok: false, text: 'Email tidak dapat digunakan' };
    }
    return { ok: true, text: 'Email valid' };
  }, [regEmail]);

  const passwordPolicy = useMemo(
    () =>
      evaluatePasswordPolicy(regPassword, {
        nim: verifiedStudent?.nim || claimNim,
        username: regUsername,
      }),
    [regPassword, verifiedStudent, claimNim, regUsername]
  );

  const passwordsMatch = useMemo(() => {
    if (!regConfirmPassword) return null;
    return regPassword === regConfirmPassword;
  }, [regPassword, regConfirmPassword]);

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setErrorMsg('');
    setUnconfirmedEmail('');
    if (nextMode === 'register') {
      setSuccessMsg('');
      onModeChange?.('register');
    } else {
      onModeChange?.('login');
    }
  };

  const broadcastClaimSuccess = useCallback(() => {
    removeStorageKey(ROSTER_CACHE_KEY);
    removeStorageKey(ANGGOTA_CACHE_KEY);
    emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
    emitPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED);
    window.dispatchEvent(new Event('sifp013-roster-updated'));
    window.dispatchEvent(new Event('profil-updated'));
  }, []);

  const resolveEmailFromIdentifier = async (rawInput) => {
    const clean = sanitizeIdentifier(rawInput);
    if (!clean) return null;

    if (clean === 'admin' || clean === ADMIN_EMAIL) return ADMIN_EMAIL;
    if (clean.includes('@')) {
      if (!SAFE_EMAIL_RE.test(clean)) return null;
      return clean;
    }

    if (!SAFE_IDENTIFIER_RE.test(clean)) return null;

    const { data, error } = await supabase
      .from('mahasiswa')
      .select('email')
      .or(`username.eq."${clean}",nickname.eq."${clean}",nim.eq."${clean}"`)
      .maybeSingle();

    if (!error && data?.email) {
      return normalizeEmail(data.email);
    }

    return null;
  };

  const handleResendVerificationEmail = async (targetEmailRaw) => {
    if (resendingOtp || !isSupabaseConfigured) return;
    const targetEmail = normalizeEmail(targetEmailRaw);
    if (!targetEmail || !SAFE_EMAIL_RE.test(targetEmail)) {
      setErrorMsg('Email tidak valid.');
      return;
    }

    const safeRedirectUrl = getSafeAuthRedirectUrl('/');
    if (!isAuthOriginTrusted || !safeRedirectUrl) {
      setErrorMsg('Domain tidak resmi. Pengiriman diblokir.');
      return;
    }

    const throttle = readThrottle();
    if (throttle.resendUntil > Date.now()) {
      const rem = Math.ceil((throttle.resendUntil - Date.now()) / 1000);
      setErrorMsg(`Tunggu ${rem} detik untuk kirim ulang.`);
      return;
    }

    setResendingOtp(true);
    setErrorMsg('');
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: targetEmail,
        options: { emailRedirectTo: safeRedirectUrl },
      });

      if (error) {
        if (isMountedRef.current) {
          setErrorMsg(mapSafeAuthError(error, 'Gagal mengirim ulang verifikasi.'));
        }
        return;
      }

      writeThrottle({
        ...throttle,
        resendUntil: Date.now() + RESEND_OTP_COOLDOWN_SECONDS * 1000,
      });
      if (isMountedRef.current) {
        setResendCooldown(RESEND_OTP_COOLDOWN_SECONDS);
        setSuccessMsg(`Kode verifikasi dikirim ulang ke ${maskEmail(targetEmail)}.`);
      }
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal mengirim ulang verifikasi.');
    } finally {
      if (isMountedRef.current) setResendingOtp(false);
    }
  };

  // ==================== LOGIN REGULER ====================
  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading) return;
    setErrorMsg('');
    setSuccessMsg('');
    setUnconfirmedEmail('');

    if (!isAuthOriginTrusted) {
      setErrorMsg('Domain tidak resmi. Buka alamat portal resmi untuk masuk.');
      return;
    }

    if (!isSupabaseConfigured) {
      setErrorMsg('Layanan autentikasi belum terkonfigurasi.');
      return;
    }

    const throttle = readThrottle();
    if (throttle.lockUntil > Date.now()) {
      const rem = Math.ceil((throttle.lockUntil - Date.now()) / 1000);
      setLoginLockSeconds(rem);
      setErrorMsg(`Tunggu ${rem} detik sebelum mencoba lagi.`);
      return;
    }

    if (!identifier.trim() || !password) {
      setErrorMsg('Isi identitas & kata sandi.');
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const resolvedEmail = await resolveEmailFromIdentifier(identifier);
      if (!resolvedEmail) {
        const nextFails = throttle.fails + 1;
        writeThrottle({ ...throttle, fails: nextFails });
        if (isMountedRef.current) setErrorMsg('Identitas atau kata sandi salah.');
        return;
      }

      const { error } = await supabase.auth.signInWithPassword({
        email: resolvedEmail,
        password,
      });

      if (error) {
        const nextFails = throttle.fails + 1;
        const msg = String(error.message || '').toLowerCase();

        if (msg.includes('email not confirmed')) {
          if (isMountedRef.current) {
            setUnconfirmedEmail(resolvedEmail);
            setErrorMsg('Email belum diverifikasi. Cek kotak masuk atau kirim ulang.');
          }
          return;
        }

        if (nextFails >= MAX_LOGIN_ATTEMPTS) {
          const nextCycles = throttle.lockCycles + 1;
          const lockDuration = BASE_LOCK_SECONDS * Math.min(4, nextCycles);
          const lockUntil = Date.now() + lockDuration * 1000;
          writeThrottle({
            ...throttle,
            fails: 0,
            lockCycles: nextCycles,
            lockUntil,
          });
          if (isMountedRef.current) {
            setLoginLockSeconds(lockDuration);
            setErrorMsg(`Gagal ${MAX_LOGIN_ATTEMPTS}x. Dikunci ${lockDuration} detik.`);
          }
          return;
        }

        writeThrottle({ ...throttle, fails: nextFails });
        if (isMountedRef.current) {
          setErrorMsg('Identitas atau kata sandi salah.');
        }
        return;
      }

      writeThrottle({
        ...throttle,
        fails: 0,
        lockCycles: 0,
        lockUntil: 0,
      });
      if (isMountedRef.current) setLoginLockSeconds(0);

      if (rememberUser) {
        writeRememberedUser(identifier.trim());
      } else {
        removeStorageKey(REMEMBER_USER_KEY);
      }

      onLoginSuccess?.();
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal masuk. Periksa koneksi internet.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    if (submittingRef.current || resettingPwd) return;
    setErrorMsg('');
    setSuccessMsg('');

    const safeRedirectUrl = getSafeAuthRedirectUrl('/#reset-password');
    if (!isAuthOriginTrusted || !safeRedirectUrl) {
      setErrorMsg('Domain tidak resmi. Permintaan reset sandi diblokir.');
      return;
    }

    if (!isSupabaseConfigured) {
      setErrorMsg('Layanan autentikasi belum terkonfigurasi.');
      return;
    }

    const throttle = readThrottle();
    if (throttle.resetUntil > Date.now()) return;

    if (!identifier.trim()) {
      setErrorMsg('Masukkan username, NIM, atau email dulu.');
      return;
    }

    submittingRef.current = true;
    setResettingPwd(true);
    try {
      const targetEmail = await resolveEmailFromIdentifier(identifier);
      if (!targetEmail || !SAFE_EMAIL_RE.test(targetEmail)) {
        // Anti-enumeration: jangan konfirmasi apakah akun ada atau tidak
        writeThrottle({
          ...throttle,
          resetUntil: Date.now() + RESET_COOLDOWN_SECONDS * 1000,
        });
        if (isMountedRef.current) {
          setResetCooldown(RESET_COOLDOWN_SECONDS);
          setSuccessMsg('Jika akun terdaftar, tautan reset telah dikirim ke email.');
        }
        return;
      }

      const { error } = await supabase.auth.resetPasswordForEmail(targetEmail, {
        redirectTo: safeRedirectUrl,
      });
      if (error) {
        if (isMountedRef.current) {
          setErrorMsg(mapSafeAuthError(error, 'Gagal mengirim tautan reset.'));
        }
        return;
      }

      writeThrottle({
        ...throttle,
        resetUntil: Date.now() + RESET_COOLDOWN_SECONDS * 1000,
      });
      if (isMountedRef.current) {
        setResetCooldown(RESET_COOLDOWN_SECONDS);
        setSuccessMsg(`Tautan reset dikirim ke ${maskEmail(targetEmail)}.`);
      }
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal mengirim tautan reset.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setResettingPwd(false);
    }
  };

  // ==================== LANGKAH 1: VERIFIKASI NIM + KODE AKTIVASI ====================
  const handleVerifyActivationCode = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading) return;
    setErrorMsg('');
    setSuccessMsg('');

    if (!isAuthOriginTrusted) {
      setErrorMsg('Domain tidak resmi. Klaim akun dinonaktifkan.');
      return;
    }

    if (!isSupabaseConfigured) {
      setErrorMsg('Layanan pendaftaran belum terkonfigurasi.');
      return;
    }

    const throttle = readThrottle();
    if (throttle.claimLockUntil > Date.now()) {
      const rem = Math.ceil((throttle.claimLockUntil - Date.now()) / 1000);
      setClaimLockSeconds(rem);
      setErrorMsg(`Terlalu banyak percobaan. Tunggu ${rem} detik.`);
      return;
    }

    const cleanNim = normalizeNim(claimNim);
    const cleanCode = formatActivationCodeInput(claimCode);

    if (cleanNim.length < 6 || cleanCode.replace('-', '').length < 6) {
      setErrorMsg('Masukkan NIM dan Kode Aktivasi dari pengurus kelas.');
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const { data, error } = await supabase.rpc('verify_activation_code', {
        p_nim: cleanNim,
        p_kode_aktivasi: cleanCode,
      });

      if (error) {
        if (isMountedRef.current) {
          setErrorMsg('Gagal memverifikasi kode. Coba lagi.');
        }
        return;
      }

      if (!data?.valid) {
        const nextFails = throttle.claimFails + 1;
        if (nextFails >= MAX_CLAIM_ATTEMPTS) {
          const lockDuration = BASE_LOCK_SECONDS * 2;
          writeThrottle({
            ...throttle,
            claimFails: 0,
            claimLockUntil: Date.now() + lockDuration * 1000,
          });
          if (isMountedRef.current) {
            setClaimLockSeconds(lockDuration);
            setErrorMsg(`Terlalu banyak percobaan gagal. Tunggu ${lockDuration} detik.`);
          }
          return;
        }
        writeThrottle({ ...throttle, claimFails: nextFails });
        if (isMountedRef.current) {
          setErrorMsg('NIM atau Kode Aktivasi tidak valid.');
        }
        return;
      }

      writeThrottle({ ...throttle, claimFails: 0, claimLockUntil: 0 });

      const studentInfo = {
        id: data.mahasiswa_id,
        nim: sanitizePlainText(data.nim || cleanNim, { maxLen: 32 }),
        nama: sanitizePlainText(data.nama || '', { maxLen: 140 }),
        nickname: sanitizePlainText(data.nickname || '', { maxLen: 40 }),
      };

      if (isMountedRef.current) {
        setVerifiedStudent(studentInfo);
        if (!regUsername.trim()) {
          const suggested =
            studentInfo.nickname && SAFE_USERNAME_RE.test(studentInfo.nickname.toLowerCase())
              ? studentInfo.nickname.toLowerCase()
              : suggestUsernameFromName(studentInfo.nama);
          if (suggested) setRegUsername(suggested);
        }
        setClaimStep(2);
        setSuccessMsg('Identitas roster terverifikasi. Lanjutkan buat akun.');
      }
    } catch {
      if (isMountedRef.current) setErrorMsg('Koneksi bermasalah. Coba lagi.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  // Eksekusi RPC Lapis 2 (setelah email_confirmed_at terverifikasi)
  const executeClaimRpc = useCallback(async ({ nim, code, username }) => {
    const { data: claimRes, error: claimErr } = await supabase.rpc('claim_mahasiswa_account', {
      p_nim: normalizeNim(nim),
      p_kode_aktivasi: formatActivationCodeInput(code),
      p_username: username.trim().toLowerCase(),
    });

    if (claimErr) {
      return { ok: false, message: 'Gagal menautkan akun. Coba lagi.' };
    }
    if (!claimRes?.success) {
      return {
        ok: false,
        code: claimRes?.code || '',
        message: claimRes?.message || 'Verifikasi klaim akun gagal.',
      };
    }
    return { ok: true, data: claimRes };
  }, []);

  // ==================== LANGKAH 2: SIGNUP & KIRIM OTP/EMAIL VERIFIKASI ====================
  const handleCreateAccountSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading) return;
    setErrorMsg('');
    setSuccessMsg('');

    const safeEmailRedirectUrl = getSafeAuthRedirectUrl('/');
    if (!isAuthOriginTrusted || !safeEmailRedirectUrl) {
      setErrorMsg('Domain tidak resmi. Aktivasi hanya di alamat portal resmi.');
      return;
    }

    if (!isSupabaseConfigured || !verifiedStudent) {
      setErrorMsg('Verifikasi NIM & Kode Aktivasi terlebih dahulu.');
      setClaimStep(1);
      return;
    }

    const cleanUsername = regUsername.trim().toLowerCase();
    const cleanEmail = normalizeEmail(regEmail);

    if (!SAFE_USERNAME_RE.test(cleanUsername) || RESERVED_USERNAMES.has(cleanUsername)) {
      setErrorMsg('Username 3–25 karakter (a-z, 0-9, . _ -) dan bukan kata terlarang.');
      return;
    }

    if (!SAFE_EMAIL_RE.test(cleanEmail) || cleanEmail === ADMIN_EMAIL) {
      setErrorMsg('Format email tidak valid.');
      return;
    }

    if (!passwordPolicy?.valid) {
      setErrorMsg('Sandi min. 8 karakter (huruf + angka) dan tidak umum.');
      return;
    }

    if (regPassword !== regConfirmPassword) {
      setErrorMsg('Konfirmasi sandi tidak cocok.');
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
        email: cleanEmail,
        password: regPassword,
        options: {
          emailRedirectTo: safeEmailRedirectUrl,
          data: {
            nama: verifiedStudent.nama,
            nickname: cleanUsername,
            username: cleanUsername,
            nim: verifiedStudent.nim,
            account_type: 'internal',
          },
        },
      });

      if (signUpError) {
        if (isMountedRef.current) {
          setErrorMsg(mapSafeAuthError(signUpError, 'Gagal mendaftar. Coba lagi.'));
        }
        return;
      }

      // Jika email sudah langsung terkonfirmasi (mis. auto-confirm di dev), langsung klaim via RPC
      const isImmediatelyConfirmed = Boolean(
        signUpData?.session && signUpData?.user?.email_confirmed_at
      );

      if (isImmediatelyConfirmed) {
        const claimed = await executeClaimRpc({
          nim: verifiedStudent.nim,
          code: claimCode,
          username: cleanUsername,
        });

        if (!claimed.ok) {
          if (isMountedRef.current) setErrorMsg(claimed.message);
          return;
        }

        broadcastClaimSuccess();
        onLoginSuccess?.();
        return;
      }

      // Alur produksi standar: wajib verifikasi OTP / klik tautan email terlebih dahulu
      const throttle = readThrottle();
      writeThrottle({
        ...throttle,
        resendUntil: Date.now() + RESEND_OTP_COOLDOWN_SECONDS * 1000,
      });

      if (isMountedRef.current) {
        setResendCooldown(RESEND_OTP_COOLDOWN_SECONDS);
        setOtpToken('');
        setClaimStep(3);
        setSuccessMsg(`Kode verifikasi dikirim ke ${maskEmail(cleanEmail)}.`);
      }
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal mendaftar. Periksa koneksi internet.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  // ==================== LANGKAH 3: VERIFIKASI OTP & EKSEKUSI RPC KLAIM ====================
  const handleVerifyOtpAndClaim = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading || !verifiedStudent) return;
    setErrorMsg('');
    setSuccessMsg('');

    const cleanEmail = normalizeEmail(regEmail);
    const cleanOtp = otpToken.replace(/\D/g, '').trim();
    const cleanUsername = regUsername.trim().toLowerCase();

    if (cleanOtp.length < 6) {
      setErrorMsg('Masukkan kode OTP 6–8 digit dari email.');
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const { error: otpErr } = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: cleanOtp,
        type: 'signup',
      });

      if (otpErr) {
        if (isMountedRef.current) {
          setErrorMsg(mapSafeAuthError(otpErr, 'Kode OTP salah atau kedaluwarsa.'));
        }
        return;
      }

      const claimed = await executeClaimRpc({
        nim: verifiedStudent.nim,
        code: claimCode,
        username: cleanUsername,
      });

      if (!claimed.ok) {
        if (isMountedRef.current) setErrorMsg(claimed.message);
        return;
      }

      broadcastClaimSuccess();
      onLoginSuccess?.();
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal memverifikasi OTP. Coba lagi.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  // Fallback jika user mengklik link verifikasi di email alih-alih mengetik OTP
  const handleCheckEmailLinkConfirmed = async () => {
    if (submittingRef.current || loading || !verifiedStudent) return;
    setErrorMsg('');
    setSuccessMsg('');

    const cleanEmail = normalizeEmail(regEmail);
    const cleanUsername = regUsername.trim().toLowerCase();

    submittingRef.current = true;
    setLoading(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session) {
        const { error: signInErr } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password: regPassword,
        });
        if (signInErr) {
          if (isMountedRef.current) {
            setErrorMsg(
              mapSafeAuthError(
                signInErr,
                'Email belum terkonfirmasi. Klik tautan di email atau masukkan kode OTP.'
              )
            );
          }
          return;
        }
      }

      const claimed = await executeClaimRpc({
        nim: verifiedStudent.nim,
        code: claimCode,
        username: cleanUsername,
      });

      if (!claimed.ok) {
        if (isMountedRef.current) setErrorMsg(claimed.message);
        return;
      }

      broadcastClaimSuccess();
      onLoginSuccess?.();
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal memeriksa status verifikasi.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  const handlePasswordKeyEvent = (e) => {
    if (typeof e.getModifierState === 'function') {
      setCapsLockOn(e.getModifierState('CapsLock'));
    }
  };

  const isStep2SubmitBlocked =
    !isAuthOriginTrusted ||
    loading ||
    !verifiedStudent ||
    Boolean(usernameStatus && !usernameStatus.ok) ||
    Boolean(emailStatus && !emailStatus.ok) ||
    !passwordPolicy?.valid ||
    regPassword !== regConfirmPassword;

  return (
    <div className="max-w-md mx-auto py-6 sm:py-8 animate-fade-in">
      <div className="surface-card rounded-2xl overflow-hidden">
        {/* Garis Aksen Atas Semantik */}
        <div
          aria-hidden="true"
          className={`h-[2.5px] w-full bg-gradient-to-r ${
            mode === 'register'
              ? 'from-[#059669] via-[#34D399] to-[#38BDF8]'
              : 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]'
          }`}
        />

        {/* Header Minimalis Adaptif */}
        <div className="px-6 pt-5 pb-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <div>
            <span className="badge-info inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full">
              <ShieldCheck className="w-3 h-3" />
              <span>03SIFP013 • UNPAM</span>
            </span>
            <h2 className="text-xl font-extrabold text-[var(--text-primary)] tracking-tight mt-2">
              {mode === 'login' ? 'Masuk Portal' : 'Klaim Akun Mahasiswa'}
            </h2>
          </div>

          <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
            {mode === 'login' ? (
              <LogIn className="w-5 h-5" />
            ) : (
              <UserPlus className="w-5 h-5" />
            )}
          </div>
        </div>

        <div className="p-6 sm:p-7 space-y-5">
          {/* Tab Masuk / Klaim Akun — Segmented Control */}
          <div className="segmented-control grid grid-cols-2 w-full" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => switchMode('login')}
              className={`py-2 px-3 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors duration-200 cursor-pointer ${
                mode === 'login'
                  ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Masuk</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              onClick={() => switchMode('register')}
              className={`py-2 px-3 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors duration-200 cursor-pointer ${
                mode === 'register'
                  ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Klaim Akun</span>
            </button>
          </div>

          {!isAuthOriginTrusted && (
            <div
              role="alert"
              className="p-3 rounded-xl badge-warning text-xs font-bold flex items-center gap-2 animate-fade-in"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Domain tidak resmi. Autentikasi dinonaktifkan demi keamanan.</span>
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="p-3 rounded-xl badge-success text-xs font-bold flex items-center gap-2 animate-fade-in"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="p-3 rounded-xl badge-danger text-xs font-bold space-y-2 animate-fade-in"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
              {unconfirmedEmail && mode === 'login' && (
                <button
                  type="button"
                  disabled={resendingOtp || resendCooldown > 0}
                  onClick={() => handleResendVerificationEmail(unconfirmedEmail)}
                  className="text-[11px] font-extrabold underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3 h-3 ${resendingOtp ? 'animate-spin' : ''}`} />
                  <span>
                    {resendCooldown > 0
                      ? `Kirim ulang (${resendCooldown}d)`
                      : 'Kirim ulang email verifikasi'}
                  </span>
                </button>
              )}
            </div>
          )}

          {mode === 'login' ? (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor={loginIdFieldId}
                  className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                >
                  Username / NIM / Email
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={loginIdFieldId}
                    type="text"
                    autoComplete="username"
                    maxLength={80}
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="username / NIM / email"
                    className="w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor={loginPwdFieldId}
                    className="block text-xs font-bold text-[var(--text-secondary)]"
                  >
                    Kata Sandi
                  </label>
                  {capsLockOn && (
                    <span className="badge-warning text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                      CapsLock
                    </span>
                  )}
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={loginPwdFieldId}
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    maxLength={128}
                    value={password}
                    onKeyUp={handlePasswordKeyEvent}
                    onKeyDown={handlePasswordKeyEvent}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Kata sandi"
                    className="w-full pl-10 pr-10 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer transition-colors duration-200"
                    aria-label={showPassword ? 'Sembunyikan sandi' : 'Tampilkan sandi'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] font-semibold cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberUser}
                    onChange={(e) => setRememberUser(e.target.checked)}
                    className="rounded border-[var(--border-strong)] accent-[var(--accent-royal)] focus:ring-[var(--accent-royal)]"
                  />
                  <span>Ingat akun</span>
                </label>

                <button
                  type="button"
                  disabled={resettingPwd || resetCooldown > 0 || !isAuthOriginTrusted}
                  onClick={handleForgotPassword}
                  className="text-xs font-bold text-[var(--accent-royal)] hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>
                    {resettingPwd
                      ? 'Mengirim...'
                      : resetCooldown > 0
                      ? `Tunggu ${resetCooldown}d`
                      : 'Lupa sandi?'}
                  </span>
                </button>
              </div>

              <button
                type="submit"
                disabled={loading || loginLockSeconds > 0 || !isAuthOriginTrusted}
                className="btn-primary w-full py-2.5 px-4 text-xs font-extrabold"
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <LogIn className="w-4 h-4" />
                )}
                <span>
                  {loginLockSeconds > 0
                    ? `Terkunci (${loginLockSeconds}d)`
                    : loading
                    ? 'Memproses...'
                    : 'Masuk'}
                </span>
              </button>

              <p className="text-center text-xs text-[var(--text-muted)] pt-1">
                Belum aktivasi akun?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className="font-extrabold text-[var(--accent-royal)] hover:underline cursor-pointer"
                >
                  Klaim NIM
                </button>
              </p>
            </form>
          ) : (
            <div className="space-y-4">
              {/* Indikator Progres 2 Lapis */}
              <div className="grid grid-cols-2 gap-2">
                <div
                  className={`px-3 py-2 rounded-xl border text-[11px] font-extrabold flex items-center gap-2 transition-colors duration-200 ${
                    claimStep === 1 ? 'badge-royal' : 'badge-success'
                  }`}
                >
                  <span className="w-5 h-5 rounded-full bg-current/15 inline-flex items-center justify-center text-[10px]">
                    1
                  </span>
                  <span className="truncate">NIM &amp; Kode</span>
                </div>
                <div
                  className={`px-3 py-2 rounded-xl border text-[11px] font-extrabold flex items-center gap-2 transition-colors duration-200 ${
                    claimStep >= 2
                      ? 'badge-royal'
                      : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                  }`}
                >
                  <span className="w-5 h-5 rounded-full bg-current/15 inline-flex items-center justify-center text-[10px]">
                    2
                  </span>
                  <span className="truncate">
                    {claimStep === 3 ? 'Verifikasi OTP' : 'Akun & OTP'}
                  </span>
                </div>
              </div>

              {/* LANGKAH 1: VERIFIKASI NIM + KODE AKTIVASI */}
              {claimStep === 1 && (
                <form onSubmit={handleVerifyActivationCode} className="space-y-3.5 animate-fade-in">
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Masukkan NIM dan Kode Aktivasi sekali pakai dari Admin/Sekretaris kelas.
                  </p>

                  <div>
                    <label
                      htmlFor={claimNimFieldId}
                      className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                    >
                      NIM Mahasiswa
                    </label>
                    <div className="relative">
                      <Hash className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id={claimNimFieldId}
                        type="text"
                        inputMode="numeric"
                        maxLength={16}
                        value={claimNim}
                        onChange={(e) => setClaimNim(normalizeNim(e.target.value))}
                        placeholder="25101170xxxx"
                        className="w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm font-mono font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor={claimCodeFieldId}
                      className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                    >
                      Kode Aktivasi Unik
                    </label>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id={claimCodeFieldId}
                        type="text"
                        autoComplete="off"
                        maxLength={9}
                        value={claimCode}
                        onChange={(e) => setClaimCode(formatActivationCodeInput(e.target.value))}
                        placeholder="XXXX-XXXX"
                        className="w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm font-mono font-extrabold tracking-widest uppercase text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={
                      loading ||
                      claimLockSeconds > 0 ||
                      !isAuthOriginTrusted ||
                      claimNim.length < 6 ||
                      claimCode.replace('-', '').length < 6
                    }
                    className="btn-primary w-full py-2.5 px-4 text-xs font-extrabold"
                  >
                    {loading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ArrowRight className="w-4 h-4" />
                    )}
                    <span>
                      {claimLockSeconds > 0
                        ? `Tunggu (${claimLockSeconds}d)`
                        : loading
                        ? 'Memeriksa...'
                        : 'Cek NIM & Lanjutkan'}
                    </span>
                  </button>
                </form>
              )}

              {/* LANGKAH 2: BUAT USERNAME, EMAIL & KATA SANDI */}
              {claimStep === 2 && verifiedStudent && (
                <form onSubmit={handleCreateAccountSubmit} className="space-y-3.5 animate-fade-in">
                  {/* Kartu Identitas Terkunci */}
                  <div className="surface-subcard p-3.5 rounded-xl flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <BadgeCheck className="w-5 h-5 text-[#059669] dark:text-[#34D399] shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                          {verifiedStudent.nama}
                        </p>
                        <span className="badge-indigo inline-block text-[10.5px] font-mono font-bold px-2 py-0.2 rounded-md mt-0.5">
                          {verifiedStudent.nim}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setClaimStep(1);
                        setErrorMsg('');
                        setSuccessMsg('');
                      }}
                      className="btn-ghost px-2.5 py-1 text-[11px] shrink-0"
                    >
                      <ArrowLeft className="w-3 h-3" />
                      <span>Ubah</span>
                    </button>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label
                        htmlFor={regUserFieldId}
                        className="block text-xs font-bold text-[var(--text-secondary)]"
                      >
                        Username
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          const suggested = suggestUsernameFromName(verifiedStudent.nama);
                          if (suggested) setRegUsername(suggested);
                        }}
                        className="text-[10px] font-extrabold text-[var(--accent-royal)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                      >
                        <Sparkles className="w-2.5 h-2.5" />
                        <span>Saran</span>
                      </button>
                    </div>
                    <div className="relative">
                      <User className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id={regUserFieldId}
                        type="text"
                        autoComplete="username"
                        maxLength={25}
                        value={regUsername}
                        onChange={(e) => setRegUsername(e.target.value.replace(/\s+/g, ''))}
                        placeholder="username"
                        className="w-full pl-10 pr-3 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                      />
                    </div>
                    {usernameStatus && (
                      <p
                        className={`text-[10px] font-bold mt-1 ${
                          usernameStatus.ok
                            ? 'text-[#059669] dark:text-[#34D399]'
                            : 'text-[#E11D48] dark:text-[#FB7185]'
                        }`}
                      >
                        {usernameStatus.text}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor={regEmailFieldId}
                      className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                    >
                      Email Aktif (Untuk OTP)
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id={regEmailFieldId}
                        type="email"
                        autoComplete="email"
                        maxLength={100}
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        placeholder="nama@email.com"
                        className={`w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors duration-200 ${
                          emailStatus && !emailStatus.ok
                            ? 'border-[#E11D48] dark:border-[#FB7185] focus:ring-rose-500/30'
                            : 'border-[var(--border-strong)] focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)]'
                        }`}
                      />
                    </div>
                    {emailStatus && (
                      <p
                        className={`text-[10px] font-bold mt-1 ${
                          emailStatus.ok
                            ? 'text-[#059669] dark:text-[#34D399]'
                            : 'text-[#E11D48] dark:text-[#FB7185]'
                        }`}
                      >
                        {emailStatus.text}
                      </p>
                    )}
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label
                        htmlFor={regPwdFieldId}
                        className="block text-xs font-bold text-[var(--text-secondary)]"
                      >
                        Kata Sandi
                      </label>
                      {passwordPolicy && (
                        <span className={`text-[10px] font-extrabold ${passwordPolicy.textCls}`}>
                          {passwordPolicy.label}
                        </span>
                      )}
                    </div>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id={regPwdFieldId}
                        type={showRegPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        maxLength={128}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        placeholder="Min. 8 karakter (huruf + angka)"
                        className="w-full pl-10 pr-10 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegPassword((prev) => !prev)}
                        className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer transition-colors duration-200"
                        aria-label={showRegPassword ? 'Sembunyikan sandi' : 'Tampilkan sandi'}
                      >
                        {showRegPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                    {passwordPolicy && (
                      <div className="mt-1.5 space-y-1.5">
                        <div className="w-full h-1 bg-[var(--bg-muted)] rounded-full overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 ${passwordPolicy.widthCls} ${passwordPolicy.barCls}`}
                          />
                        </div>
                        <div className="flex flex-wrap gap-1 text-[10px] font-bold">
                          <span
                            className={`px-2 py-0.5 rounded-full ${
                              passwordPolicy.checks.minLen
                                ? 'badge-success'
                                : 'bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-muted)]'
                            }`}
                          >
                            8+ Karakter
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full ${
                              passwordPolicy.checks.hasLetter
                                ? 'badge-success'
                                : 'bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-muted)]'
                            }`}
                          >
                            Huruf
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full ${
                              passwordPolicy.checks.hasNumber
                                ? 'badge-success'
                                : 'bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-muted)]'
                            }`}
                          >
                            Angka
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label
                        htmlFor={regConfirmFieldId}
                        className="block text-xs font-bold text-[var(--text-secondary)]"
                      >
                        Konfirmasi Sandi
                      </label>
                      {passwordsMatch !== null && (
                        <span
                          className={`text-[10px] font-extrabold ${
                            passwordsMatch
                              ? 'text-[#059669] dark:text-[#34D399]'
                              : 'text-[#E11D48] dark:text-[#FB7185]'
                          }`}
                        >
                          {passwordsMatch ? 'Cocok' : 'Tidak cocok'}
                        </span>
                      )}
                    </div>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id={regConfirmFieldId}
                        type={showRegPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        maxLength={128}
                        value={regConfirmPassword}
                        onChange={(e) => setRegConfirmPassword(e.target.value)}
                        placeholder="Ulangi sandi"
                        className={`w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors duration-200 ${
                          passwordsMatch === false
                            ? 'border-[#E11D48] dark:border-[#FB7185] focus:ring-rose-500/30'
                            : 'border-[var(--border-strong)] focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)]'
                        }`}
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isStep2SubmitBlocked}
                    className="btn-success w-full py-2.5 px-4 text-xs font-extrabold mt-1"
                  >
                    {loading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                    <span>{loading ? 'Mengirim Verifikasi...' : 'Kirim Kode Verifikasi'}</span>
                  </button>
                </form>
              )}

              {/* LANGKAH 3: VERIFIKASI OTP / LINK EMAIL + EKSEKUSI RPC KLAIM */}
              {claimStep === 3 && verifiedStudent && (
                <form onSubmit={handleVerifyOtpAndClaim} className="space-y-4 animate-fade-in">
                  <div className="surface-subcard p-3.5 rounded-xl space-y-1">
                    <p className="text-xs font-extrabold text-[var(--text-primary)]">
                      Verifikasi Email Diperlukan
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                      Masukkan kode OTP dari{' '}
                      <strong className="text-[var(--text-primary)]">
                        {maskEmail(regEmail)}
                      </strong>
                      , atau klik tautan konfirmasi lalu tekan <strong>Cek Status</strong>.
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label
                        htmlFor={otpFieldId}
                        className="block text-xs font-bold text-[var(--text-secondary)]"
                      >
                        Kode OTP Email
                      </label>
                      <button
                        type="button"
                        disabled={resendingOtp || resendCooldown > 0}
                        onClick={() => handleResendVerificationEmail(regEmail)}
                        className="text-[11px] font-extrabold text-[var(--accent-royal)] hover:underline disabled:text-[var(--text-muted)] disabled:cursor-not-allowed cursor-pointer"
                      >
                        {resendingOtp
                          ? 'Mengirim...'
                          : resendCooldown > 0
                          ? `Kirim ulang (${resendCooldown}d)`
                          : 'Kirim Ulang'}
                      </button>
                    </div>
                    <input
                      ref={otpInputRef}
                      id={otpFieldId}
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={8}
                      value={otpToken}
                      onChange={(e) => setOtpToken(e.target.value.replace(/\D/g, '').slice(0, 8))}
                      placeholder="123456"
                      className="w-full px-4 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-center font-mono text-lg tracking-widest font-extrabold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={loading || otpToken.trim().length < 6}
                    className="btn-success w-full py-2.5 px-4 text-xs font-extrabold"
                  >
                    {loading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4" />
                    )}
                    <span>{loading ? 'Memverifikasi...' : 'Verifikasi & Aktifkan Akun'}</span>
                  </button>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={handleCheckEmailLinkConfirmed}
                      className="btn-ghost flex-1 py-2 px-3 text-xs"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                      <span>Cek Status Link Email</span>
                    </button>

                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => {
                        setClaimStep(2);
                        setErrorMsg('');
                        setSuccessMsg('');
                      }}
                      className="btn-ghost py-2 px-3 text-xs"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Kembali</span>
                    </button>
                  </div>
                </form>
              )}

              <p className="text-center text-xs text-[var(--text-muted)] pt-1">
                Sudah punya akun?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="font-extrabold text-[var(--accent-royal)] hover:underline cursor-pointer"
                >
                  Masuk
                </button>
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}