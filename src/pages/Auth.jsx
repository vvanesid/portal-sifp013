import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { isAuthOriginTrusted, isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  PORTAL_EVENTS,
  emitPortalEvent,
  getSafeAuthRedirectUrl,
  maskEmail,
  normalizeEmail,
  removeStorageKey,
  sanitizePlainText,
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
  User,
  UserPlus,
} from 'lucide-react';

const ADMIN_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);
const LOGIN_THROTTLE_KEY = 'sifp013_auth_throttle_v3';
const ROSTER_CACHE_KEY = 'sifp013_mhs_roster_v5';
const ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v4';
const MAX_FAILED_ATTEMPTS = 5;
const MAX_CLAIM_ATTEMPTS = 5;
const BASE_LOCKOUT_MS = 30 * 1000;
const RESET_COOLDOWN_MS = 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;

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

function validateStrongPassword(pwd, context = {}) {
  if (typeof pwd !== 'string' || pwd.length < 8) {
    return 'Sandi minimal 8 karakter.';
  }
  if (!/[A-Za-z]/.test(pwd) || !/\d/.test(pwd)) {
    return 'Sandi wajib kombinasi huruf & angka.';
  }
  const lower = pwd.toLowerCase();
  if (WEAK_PASSWORDS.has(lower)) {
    return 'Sandi terlalu umum.';
  }
  const cleanNim = normalizeNim(context.nim || '');
  const cleanUser = String(context.username || '').trim().toLowerCase();
  if (
    (cleanNim.length >= 4 && lower.includes(cleanNim)) ||
    (cleanUser.length >= 4 && lower.includes(cleanUser))
  ) {
    return 'Sandi dilarang memuat NIM/username.';
  }
  return null;
}

function readThrottleState() {
  const empty = {
    fails: 0,
    lockCycles: 0,
    lockUntil: 0,
    claimFails: 0,
    claimLockUntil: 0,
    lastResetAt: 0,
    resendUntil: 0,
  };
  if (typeof sessionStorage === 'undefined') return empty;
  try {
    const rawStr = sessionStorage.getItem(LOGIN_THROTTLE_KEY);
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
        lastResetAt: Number(raw.lastResetAt) || 0,
        resendUntil: Number(raw.resendUntil) || 0,
      };
    }
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
  return empty;
}

function writeThrottleState(state) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(LOGIN_THROTTLE_KEY, JSON.stringify(state));
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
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
    return 'Terlalu banyak permintaan. Coba sebentar lagi.';
  }
  if (msg.includes('weak password') || msg.includes('password should be')) {
    return 'Kata sandi belum memenuhi syarat keamanan.';
  }
  if (msg.includes('network') || msg.includes('fetch')) {
    return 'Koneksi bermasalah. Coba lagi.';
  }
  return fallbackMsg;
}

export default function Auth({ showAlert, onLoginSuccess }) {
  const loginUserFieldId = useId();
  const loginPwdFieldId = useId();
  const claimNimFieldId = useId();
  const claimCodeFieldId = useId();
  const regUserFieldId = useId();
  const regEmailFieldId = useId();
  const regPwdFieldId = useId();
  const otpFieldId = useId();

  const [mode, setMode] = useState('login');
  const [loading, setLoading] = useState(false);
  const [resendingOtp, setResendingOtp] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [cooldownSec, setCooldownSec] = useState(0);
  const [claimCooldownSec, setClaimCooldownSec] = useState(0);
  const [resendCooldownSec, setResendCooldownSec] = useState(0);
  const [unconfirmedEmail, setUnconfirmedEmail] = useState('');

  // State Login
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPwd, setShowLoginPwd] = useState(false);

  // State Klaim Akun 2 Lapis (step 1: NIM + Kode, step 2: Akun, step 3: OTP Email)
  const [claimStep, setClaimStep] = useState(1);
  const [claimNim, setClaimNim] = useState('');
  const [claimCode, setClaimCode] = useState('');
  const [verifiedStudent, setVerifiedStudent] = useState(null);

  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPwd, setShowRegPwd] = useState(false);
  const [otpToken, setOtpToken] = useState('');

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
    const syncCooldown = () => {
      const { lockUntil, claimLockUntil, resendUntil } = readThrottleState();
      const now = Date.now();
      setCooldownSec(Math.max(0, Math.ceil((lockUntil - now) / 1000)));
      setClaimCooldownSec(Math.max(0, Math.ceil((claimLockUntil - now) / 1000)));
      setResendCooldownSec(Math.max(0, Math.ceil((resendUntil - now) / 1000)));
    };
    syncCooldown();
    const timer = window.setInterval(syncCooldown, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (mode === 'register' && claimStep === 3) {
      const focusTimer = window.setTimeout(() => otpInputRef.current?.focus(), 60);
      return () => window.clearTimeout(focusTimer);
    }
    return undefined;
  }, [mode, claimStep]);

  const passwordStrength = useMemo(() => {
    if (!regPassword) return null;
    const lower = regPassword.toLowerCase();
    if (WEAK_PASSWORDS.has(lower)) {
      return { label: 'Terlalu umum', cls: 'text-[#E11D48] dark:text-[#FB7185]' };
    }
    const hasLen = regPassword.length >= 8;
    const hasLetter = /[A-Za-z]/.test(regPassword);
    const hasDigit = /\d/.test(regPassword);
    const hasSymbol = /[^A-Za-z0-9]/.test(regPassword);
    const score = [hasLen, hasLetter, hasDigit, hasSymbol].filter(Boolean).length;
    if (score >= 4) return { label: 'Kuat', cls: 'text-[#059669] dark:text-[#34D399]' };
    if (hasLen && hasLetter && hasDigit) {
      return { label: 'Standar', cls: 'text-[var(--accent-royal)]' };
    }
    return { label: 'Lemah', cls: 'text-[#E11D48] dark:text-[#FB7185]' };
  }, [regPassword]);

  const switchMode = (targetMode) => {
    setMode(targetMode);
    setErrorMsg('');
    setSuccessMsg('');
    setUnconfirmedEmail('');
  };

  const broadcastClaimSync = useCallback(() => {
    removeStorageKey(ROSTER_CACHE_KEY);
    removeStorageKey(ANGGOTA_CACHE_KEY);
    emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
    emitPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED);
    window.dispatchEvent(new Event('sifp013-roster-updated'));
    window.dispatchEvent(new Event('profil-updated'));
  }, []);

  const resolveLoginEmail = async (rawInput) => {
    const clean = sanitizeIdentifier(rawInput);
    if (!clean) return null;
    if (clean === 'admin' || clean === ADMIN_EMAIL) return ADMIN_EMAIL;
    if (clean.includes('@')) {
      if (!SAFE_EMAIL_RE.test(clean)) {
        return null;
      }
      return clean;
    }

    if (!SAFE_IDENTIFIER_RE.test(clean)) {
      return null;
    }

    const { data, error } = await supabase
      .from('mahasiswa')
      .select('email')
      .or(`username.eq."${clean}",nickname.eq."${clean}",nim.eq."${clean}"`)
      .maybeSingle();

    if (error || !data?.email) {
      return null;
    }
    return normalizeEmail(data.email);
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

    const throttle = readThrottleState();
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

      writeThrottleState({
        ...throttle,
        resendUntil: Date.now() + RESEND_COOLDOWN_MS,
      });
      if (isMountedRef.current) {
        setResendCooldownSec(Math.ceil(RESEND_COOLDOWN_MS / 1000));
        setSuccessMsg(`Kode verifikasi dikirim ulang ke ${maskEmail(targetEmail)}.`);
      }
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal mengirim ulang verifikasi.');
    } finally {
      if (isMountedRef.current) setResendingOtp(false);
    }
  };

  // ==================== LOGIN REGULER ====================
  const handleLogin = async (e) => {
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

    const throttle = readThrottleState();
    if (throttle.lockUntil > Date.now()) {
      const waitSec = Math.ceil((throttle.lockUntil - Date.now()) / 1000);
      setErrorMsg(`Tunggu ${waitSec} detik sebelum mencoba lagi.`);
      return;
    }

    const inputClean = loginUsername.trim();
    if (!inputClean || !loginPassword) {
      setErrorMsg('Isi identitas & kata sandi.');
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const emailToLogin = await resolveLoginEmail(inputClean);
      if (!emailToLogin) {
        const nextFails = throttle.fails + 1;
        writeThrottleState({ ...throttle, fails: nextFails });
        if (isMountedRef.current) setErrorMsg('Identitas atau kata sandi salah.');
        return;
      }

      const { error: authError } = await supabase.auth.signInWithPassword({
        email: emailToLogin,
        password: loginPassword,
      });

      if (authError) {
        const msg = String(authError.message || '').toLowerCase();
        if (msg.includes('email not confirmed')) {
          if (isMountedRef.current) {
            setUnconfirmedEmail(emailToLogin);
            setErrorMsg('Email belum diverifikasi. Cek kotak masuk atau kirim ulang.');
          }
          return;
        }

        const nextFails = throttle.fails + 1;
        if (nextFails >= MAX_FAILED_ATTEMPTS) {
          const nextCycles = throttle.lockCycles + 1;
          const lockDurationMs = BASE_LOCKOUT_MS * Math.min(4, nextCycles);
          const lockUntil = Date.now() + lockDurationMs;
          writeThrottleState({
            ...throttle,
            fails: 0,
            lockCycles: nextCycles,
            lockUntil,
          });
          const lockSec = Math.ceil(lockDurationMs / 1000);
          if (isMountedRef.current) {
            setCooldownSec(lockSec);
            setErrorMsg(`Gagal ${MAX_FAILED_ATTEMPTS}x. Dikunci ${lockSec} detik.`);
          }
          return;
        }
        writeThrottleState({ ...throttle, fails: nextFails });
        if (isMountedRef.current) {
          setErrorMsg('Identitas atau kata sandi salah.');
        }
        return;
      }

      writeThrottleState({
        ...throttle,
        fails: 0,
        lockCycles: 0,
        lockUntil: 0,
      });
      onLoginSuccess?.();
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal masuk. Periksa koneksi internet.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  // ==================== LANGKAH 1: CEK NIM + KODE AKTIVASI ====================
  const handleVerifyActivationCode = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading) return;
    setErrorMsg('');
    setSuccessMsg('');

    if (!isAuthOriginTrusted) {
      setErrorMsg('Domain tidak resmi. Aktivasi hanya di alamat portal resmi.');
      return;
    }

    if (!isSupabaseConfigured) {
      setErrorMsg('Layanan pendaftaran belum terkonfigurasi.');
      return;
    }

    const throttle = readThrottleState();
    if (throttle.claimLockUntil > Date.now()) {
      const waitSec = Math.ceil((throttle.claimLockUntil - Date.now()) / 1000);
      setClaimCooldownSec(waitSec);
      setErrorMsg(`Terlalu banyak percobaan. Tunggu ${waitSec} detik.`);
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
        if (isMountedRef.current) setErrorMsg('Gagal memverifikasi kode. Coba lagi.');
        return;
      }

      if (!data?.valid) {
        const nextFails = throttle.claimFails + 1;
        if (nextFails >= MAX_CLAIM_ATTEMPTS) {
          const lockMs = BASE_LOCKOUT_MS * 2;
          writeThrottleState({
            ...throttle,
            claimFails: 0,
            claimLockUntil: Date.now() + lockMs,
          });
          const sec = Math.ceil(lockMs / 1000);
          if (isMountedRef.current) {
            setClaimCooldownSec(sec);
            setErrorMsg(`Terlalu banyak percobaan gagal. Tunggu ${sec} detik.`);
          }
          return;
        }
        writeThrottleState({ ...throttle, claimFails: nextFails });
        if (isMountedRef.current) {
          setErrorMsg('NIM atau Kode Aktivasi tidak valid.');
        }
        return;
      }

      writeThrottleState({ ...throttle, claimFails: 0, claimLockUntil: 0 });
      const studentInfo = {
        id: data.mahasiswa_id,
        nim: sanitizePlainText(data.nim || cleanNim, { maxLen: 32 }),
        nama: sanitizePlainText(data.nama || '', { maxLen: 140 }),
        nickname: sanitizePlainText(data.nickname || '', { maxLen: 40 }),
      };

      if (isMountedRef.current) {
        setVerifiedStudent(studentInfo);
        if (!regUsername.trim() && studentInfo.nickname) {
          const preset = studentInfo.nickname.toLowerCase().replace(/\s+/g, '');
          if (SAFE_USERNAME_RE.test(preset) && !RESERVED_USERNAMES.has(preset)) {
            setRegUsername(preset);
          }
        }
        setClaimStep(2);
        setSuccessMsg('Identitas terverifikasi. Lanjutkan buat akun.');
      }
    } catch {
      if (isMountedRef.current) setErrorMsg('Koneksi bermasalah. Coba lagi.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  // Eksekusi RPC Lapis 2 (hanya sukses bila email_confirmed_at valid)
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
        message: claimRes?.message || 'Verifikasi klaim akun gagal.',
      };
    }
    return { ok: true, data: claimRes };
  }, []);

  // ==================== LANGKAH 2: SIGNUP & KIRIM OTP EMAIL ====================
  const handleRegister = async (e) => {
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

    const usernameClean = regUsername.trim().toLowerCase().replace(/\s+/g, '');
    const emailClean = normalizeEmail(regEmail);

    if (!usernameClean || !emailClean || !regPassword) {
      setErrorMsg('Lengkapi seluruh kolom.');
      return;
    }

    if (!SAFE_USERNAME_RE.test(usernameClean) || RESERVED_USERNAMES.has(usernameClean)) {
      setErrorMsg('Username 3–25 karakter (a-z, 0-9, . _ -) dan bukan kata terlarang.');
      return;
    }

    if (!SAFE_EMAIL_RE.test(emailClean) || emailClean === ADMIN_EMAIL) {
      setErrorMsg('Format email tidak valid.');
      return;
    }

    const pwdError = validateStrongPassword(regPassword, {
      nim: verifiedStudent.nim,
      username: usernameClean,
    });
    if (pwdError) {
      setErrorMsg(pwdError);
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const { data: authData, error: signUpErr } = await supabase.auth.signUp({
        email: emailClean,
        password: regPassword,
        options: {
          emailRedirectTo: safeEmailRedirectUrl,
          data: {
            nama: verifiedStudent.nama,
            nickname: usernameClean,
            username: usernameClean,
            nim: verifiedStudent.nim,
            account_type: 'internal',
          },
        },
      });

      if (signUpErr) {
        if (isMountedRef.current) {
          setErrorMsg(mapSafeAuthError(signUpErr, 'Gagal aktivasi akun. Coba lagi.'));
        }
        return;
      }

      const isImmediatelyConfirmed = Boolean(
        authData?.session && authData?.user?.email_confirmed_at
      );

      if (isImmediatelyConfirmed) {
        const claimed = await executeClaimRpc({
          nim: verifiedStudent.nim,
          code: claimCode,
          username: usernameClean,
        });

        if (!claimed.ok) {
          if (isMountedRef.current) setErrorMsg(claimed.message);
          return;
        }

        broadcastClaimSync();
        showAlert?.('Aktivasi akun berhasil.', 'sukses');
        onLoginSuccess?.();
        return;
      }

      const throttle = readThrottleState();
      writeThrottleState({
        ...throttle,
        resendUntil: Date.now() + RESEND_COOLDOWN_MS,
      });

      if (isMountedRef.current) {
        setResendCooldownSec(Math.ceil(RESEND_COOLDOWN_MS / 1000));
        setOtpToken('');
        setClaimStep(3);
        setSuccessMsg(`Kode verifikasi dikirim ke ${maskEmail(emailClean)}.`);
      }
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal aktivasi akun. Periksa koneksi internet.');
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
    const usernameClean = regUsername.trim().toLowerCase().replace(/\s+/g, '');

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
        username: usernameClean,
      });

      if (!claimed.ok) {
        if (isMountedRef.current) setErrorMsg(claimed.message);
        return;
      }

      broadcastClaimSync();
      showAlert?.('Akun terverifikasi dan aktif.', 'sukses');
      onLoginSuccess?.();
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal memverifikasi OTP. Coba lagi.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  const handleCheckEmailLinkConfirmed = async () => {
    if (submittingRef.current || loading || !verifiedStudent) return;
    setErrorMsg('');
    setSuccessMsg('');

    const cleanEmail = normalizeEmail(regEmail);
    const usernameClean = regUsername.trim().toLowerCase().replace(/\s+/g, '');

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
        username: usernameClean,
      });

      if (!claimed.ok) {
        if (isMountedRef.current) setErrorMsg(claimed.message);
        return;
      }

      broadcastClaimSync();
      showAlert?.('Akun terverifikasi dan aktif.', 'sukses');
      onLoginSuccess?.();
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal memeriksa status verifikasi.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    if (submittingRef.current || loading) return;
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

    const inputClean = loginUsername.trim();
    if (!inputClean) {
      setErrorMsg('Masukkan username, NIM, atau email dulu.');
      return;
    }

    const throttle = readThrottleState();
    const elapsed = Date.now() - throttle.lastResetAt;
    if (elapsed < RESET_COOLDOWN_MS) {
      const waitSec = Math.ceil((RESET_COOLDOWN_MS - elapsed) / 1000);
      setErrorMsg(`Tunggu ${waitSec} detik untuk kirim ulang.`);
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const targetEmail = await resolveLoginEmail(inputClean);
      if (!targetEmail || !SAFE_EMAIL_RE.test(targetEmail)) {
        writeThrottleState({ ...throttle, lastResetAt: Date.now() });
        if (isMountedRef.current) {
          setSuccessMsg('Jika akun terdaftar, tautan reset telah dikirim ke email.');
        }
        return;
      }

      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(targetEmail, {
        redirectTo: safeRedirectUrl,
      });
      if (resetErr) {
        if (isMountedRef.current) {
          setErrorMsg(mapSafeAuthError(resetErr, 'Gagal mengirim tautan reset.'));
        }
        return;
      }

      writeThrottleState({ ...throttle, lastResetAt: Date.now() });
      if (isMountedRef.current) {
        setSuccessMsg(`Tautan reset dikirim ke ${maskEmail(targetEmail)}.`);
      }
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal mengirim tautan reset.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-36px)] flex flex-col items-center justify-center py-10 px-4">
      <div className="max-w-md w-full surface-card rounded-2xl overflow-hidden animate-fade-in">
        {/* Hero Header — Cool-Slate Obsidian + Cyber Cyan Identity */}
        <div className="hero-pattern hero-glow-border border-x-0 border-t-0 px-8 py-6 text-center">
          <span className="inline-flex items-center gap-1 text-[10px] bg-[#38BDF8]/15 text-[#38BDF8] border border-[#38BDF8]/40 px-2.5 py-0.5 rounded-full font-extrabold tracking-wider mb-2">
            <ShieldCheck className="w-3 h-3" />
            <span>03SIFP013 • UNPAM</span>
          </span>
          <h2 className="text-2xl font-extrabold text-white tracking-tight">Portal SIFP013</h2>
          <p className="mt-1 text-xs text-[#94A3B8]">
            {mode === 'login' ? 'Masuk Akun' : 'Klaim & Verifikasi Akun'}
          </p>
        </div>

        <div className="p-6 sm:p-7">
          {!isAuthOriginTrusted && (
            <div
              role="alert"
              className="badge-warning px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-start gap-2 mb-4"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>Domain tidak resmi. Autentikasi dinonaktifkan demi keamanan.</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="badge-danger px-3.5 py-2.5 rounded-xl text-xs font-bold space-y-2 mb-4"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
              {unconfirmedEmail && mode === 'login' && (
                <button
                  type="button"
                  disabled={resendingOtp || resendCooldownSec > 0}
                  onClick={() => handleResendVerificationEmail(unconfirmedEmail)}
                  className="text-[11px] font-extrabold underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3 h-3 ${resendingOtp ? 'animate-spin' : ''}`} />
                  <span>
                    {resendCooldownSec > 0
                      ? `Kirim ulang (${resendCooldownSec}d)`
                      : 'Kirim ulang email verifikasi'}
                  </span>
                </button>
              )}
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="badge-success px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-start gap-2 mb-4"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {mode === 'login' ? (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label
                  htmlFor={loginUserFieldId}
                  className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                >
                  Username / NIM / Email
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={loginUserFieldId}
                    type="text"
                    autoComplete="username"
                    maxLength={80}
                    value={loginUsername}
                    onChange={(e) => setLoginUsername(e.target.value)}
                    className="w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] text-sm transition-colors duration-200"
                    placeholder="username / NIM / email"
                  />
                </div>
              </div>
              <div>
                <label
                  htmlFor={loginPwdFieldId}
                  className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                >
                  Kata Sandi
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={loginPwdFieldId}
                    type={showLoginPwd ? 'text' : 'password'}
                    autoComplete="current-password"
                    maxLength={128}
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    className="w-full pl-10 pr-10 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] text-sm transition-colors duration-200"
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPwd((prev) => !prev)}
                    aria-label={showLoginPwd ? 'Sembunyikan sandi' : 'Lihat sandi'}
                    className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 transition-colors duration-200 cursor-pointer"
                  >
                    {showLoginPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleForgotPassword}
                  disabled={loading || !isAuthOriginTrusted}
                  className="text-xs text-[var(--accent-royal)] hover:underline font-bold inline-flex items-center gap-1 cursor-pointer transition-colors duration-200 disabled:opacity-50"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>Lupa sandi?</span>
                </button>
              </div>
              <button
                type="submit"
                disabled={loading || cooldownSec > 0 || !isAuthOriginTrusted}
                className="btn-primary w-full py-2.5 px-4 text-xs font-extrabold"
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <LogIn className="w-4 h-4" />
                )}
                <span>
                  {cooldownSec > 0
                    ? `Tunggu ${cooldownSec}d`
                    : loading
                    ? 'Memproses...'
                    : 'Masuk'}
                </span>
              </button>
              <p className="text-center text-xs text-[var(--text-muted)] pt-1">
                Belum aktivasi?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className="text-[var(--accent-royal)] font-extrabold hover:underline cursor-pointer transition-colors duration-200"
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
                      : 'bg-[var(--bg-subtle)] text-[var(--text-muted)] border-[var(--border-subtle)]'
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

              {/* LANGKAH 1: NIM + KODE AKTIVASI */}
              {claimStep === 1 && (
                <form onSubmit={handleVerifyActivationCode} className="space-y-3.5">
                  <p className="text-xs text-[var(--text-secondary)]">
                    Masukkan NIM dan Kode Aktivasi sekali pakai dari pengurus kelas.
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
                        className="w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-[var(--text-primary)] font-mono font-bold focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] text-sm transition-colors duration-200"
                        placeholder="25101170xxxx"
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
                        className="w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-[var(--text-primary)] font-mono font-extrabold tracking-widest uppercase focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] text-sm transition-colors duration-200"
                        placeholder="XXXX-XXXX"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={
                      loading ||
                      claimCooldownSec > 0 ||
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
                      {claimCooldownSec > 0
                        ? `Tunggu ${claimCooldownSec}d`
                        : loading
                        ? 'Memeriksa...'
                        : 'Cek NIM & Lanjutkan'}
                    </span>
                  </button>
                </form>
              )}

              {/* LANGKAH 2: BUAT AKUN */}
              {claimStep === 2 && verifiedStudent && (
                <form onSubmit={handleRegister} className="space-y-3.5">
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
                    <label
                      htmlFor={regUserFieldId}
                      className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                    >
                      Username
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id={regUserFieldId}
                        type="text"
                        autoComplete="username"
                        maxLength={25}
                        value={regUsername}
                        onChange={(e) => setRegUsername(e.target.value.replace(/\s+/g, ''))}
                        className="w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] text-sm transition-colors duration-200"
                        placeholder="username"
                      />
                    </div>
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
                        className="w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] text-sm transition-colors duration-200"
                        placeholder="nama@email.com"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label
                        htmlFor={regPwdFieldId}
                        className="block text-xs font-bold text-[var(--text-secondary)]"
                      >
                        Kata Sandi
                      </label>
                      {passwordStrength && (
                        <span className={`text-[10px] font-bold ${passwordStrength.cls}`}>
                          {passwordStrength.label}
                        </span>
                      )}
                    </div>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id={regPwdFieldId}
                        type={showRegPwd ? 'text' : 'password'}
                        autoComplete="new-password"
                        maxLength={128}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        className="w-full pl-10 pr-10 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] text-sm transition-colors duration-200"
                        placeholder="Min. 8 karakter (huruf + angka)"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegPwd((prev) => !prev)}
                        aria-label={showRegPwd ? 'Sembunyikan sandi' : 'Lihat sandi'}
                        className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 transition-colors duration-200 cursor-pointer"
                      >
                        {showRegPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || !isAuthOriginTrusted}
                    className="btn-primary w-full py-2.5 px-4 text-xs font-extrabold"
                  >
                    {loading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                    <span>{loading ? 'Mengirim...' : 'Kirim Kode Verifikasi'}</span>
                  </button>
                </form>
              )}

              {/* LANGKAH 3: VERIFIKASI OTP / LINK EMAIL */}
              {claimStep === 3 && verifiedStudent && (
                <form onSubmit={handleVerifyOtpAndClaim} className="space-y-3.5">
                  <div className="surface-subcard p-3.5 rounded-xl text-xs text-[var(--text-secondary)] leading-relaxed">
                    Masukkan kode OTP dari{' '}
                    <strong className="text-[var(--text-primary)]">{maskEmail(regEmail)}</strong>,
                    atau klik tautan email lalu tekan <strong>Cek Status</strong>.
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
                        disabled={resendingOtp || resendCooldownSec > 0}
                        onClick={() => handleResendVerificationEmail(regEmail)}
                        className="text-[11px] font-extrabold text-[var(--accent-royal)] hover:underline disabled:text-[var(--text-muted)] cursor-pointer"
                      >
                        {resendingOtp
                          ? 'Mengirim...'
                          : resendCooldownSec > 0
                          ? `Kirim ulang (${resendCooldownSec}d)`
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
                      <UserPlus className="w-4 h-4" />
                    )}
                    <span>{loading ? 'Memverifikasi...' : 'Verifikasi & Aktifkan'}</span>
                  </button>

                  <div className="flex items-center gap-2">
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
                      Kembali
                    </button>
                  </div>
                </form>
              )}

              <p className="text-center text-xs text-[var(--text-muted)] pt-1">
                Sudah punya akun?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="text-[var(--accent-royal)] font-extrabold hover:underline cursor-pointer transition-colors duration-200"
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