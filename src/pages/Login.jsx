import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isAuthOriginTrusted, isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  emitPortalEvent,
  getSafeAuthRedirectUrl,
  logSafeSecurityEvent,
  mapSupabaseError,
  maskEmail,
  normalizeEmail,
  readSecureStorageJson,
  removeStorageKey,
  sanitizePlainText,
  triggerHaptic,
  validateStrongPassword,
  writeSecureStorageJson,
} from '../utils/portalUtils';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Check,
  CheckCircle2,
  Hash,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  Mail,
  Moon,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Sun,
  User,
  UserPlus,
  WifiOff,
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
const SUCCESS_MORPH_DELAY_MS = 480;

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

const STRENGTH_SEGMENT_COLORS = [
  'bg-[#F43F5E]',
  'bg-[#F59E0B]',
  'bg-[#06B6D4]',
  'bg-[#10B981]',
];

function getJakartaGreeting() {
  try {
    const hourStr = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      hourCycle: 'h23',
      timeZone: 'Asia/Jakarta',
    }).format(new Date());
    const hour = Number(hourStr);
    if (hour >= 4 && hour < 11) return 'Selamat Pagi';
    if (hour >= 11 && hour < 15) return 'Selamat Siang';
    if (hour >= 15 && hour < 19) return 'Selamat Sore';
    return 'Selamat Malam';
  } catch {
    return 'Halo';
  }
}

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

function mapSafeAuthError(err, fallbackMsg) {
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('already registered') || msg.includes('already exists')) {
    return 'Email sudah terdaftar. Masuk atau verifikasi email Anda.';
  }
  if (msg.includes('email not confirmed')) {
    return 'Email belum diverifikasi. Cek kotak masuk atau kirim ulang.';
  }
  if (msg.includes('token has expired') || msg.includes('otp') || msg.includes('invalid token')) {
    return 'Kode OTP salah atau kedaluwarsa. Klik Kirim ulang untuk kode baru.';
  }
  if (msg.includes('weak password') || msg.includes('password should be')) {
    return 'Kata sandi belum memenuhi syarat keamanan.';
  }
  return mapSupabaseError(err, fallbackMsg);
}

function MorphEyeIcon({ visible }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="w-4 h-4"
      aria-hidden="true"
    >
      <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
      <circle cx="12" cy="12" r="3" />
      <line
        x1="3"
        y1="3"
        x2="21"
        y2="21"
        className={`auth-eye-slash ${visible ? '' : 'is-hidden'}`}
      />
    </svg>
  );
}

export default function Login({
  initialMode = 'login',
  theme = 'light',
  onToggleTheme,
  onBackHome,
  onModeChange,
  onLoginSuccess,
}) {
  const portalCtx = usePortalData();
  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);
  const greeting = useMemo(() => getJakartaGreeting(), []);

  const loginIdFieldId = useId();
  const loginPwdFieldId = useId();
  const resetIdFieldId = useId();
  const claimNimFieldId = useId();
  const claimCodeFieldId = useId();
  const regUserFieldId = useId();
  const regEmailFieldId = useId();
  const regPwdFieldId = useId();
  const regConfirmFieldId = useId();
  const otpFieldId = useId();

  const isInitialRegister =
    initialMode === 'register' || initialMode === 'register-eksternal';

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [mode, setMode] = useState(isInitialRegister ? 'register' : 'login');
  const [panelDir, setPanelDir] = useState('right');
  const [inlineView, setInlineView] = useState('form'); // 'form' | 'forgot' | 'verify-login'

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
  const [resetIdentifier, setResetIdentifier] = useState('');

  // State Wizard Klaim Akun 2 Lapis (Daftar)
  const [claimStep, setClaimStep] = useState(1);
  const [claimNim, setClaimNim] = useState('');
  const [claimCode, setClaimCode] = useState('');
  const [verifiedStudent, setVerifiedStudent] = useState(null);

  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [showRegConfirm, setShowRegConfirm] = useState(false);
  const [otpToken, setOtpToken] = useState('');

  // Status Request, Morph Tombol & Shake
  const [loading, setLoading] = useState(false);
  const [submitMorphState, setSubmitMorphState] = useState('idle');
  const [resettingPwd, setResettingPwd] = useState(false);
  const [resendingOtp, setResendingOtp] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [isShaking, setIsShaking] = useState(false);

  const submittingRef = useRef(false);
  const isMountedRef = useRef(true);
  const successTimerRef = useRef(null);
  const shakeTimerRef = useRef(null);
  const brandPreviewRef = useRef(null);
  const brandTiltRafRef = useRef(null);

  const loginIdInputRef = useRef(null);
  const loginPwdInputRef = useRef(null);
  const resetIdInputRef = useRef(null);
  const claimNimInputRef = useRef(null);
  const claimCodeInputRef = useRef(null);
  const regUserInputRef = useRef(null);
  const regEmailInputRef = useRef(null);
  const regPwdInputRef = useRef(null);
  const regConfirmInputRef = useRef(null);
  const otpInputRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (successTimerRef.current) window.clearTimeout(successTimerRef.current);
      if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
      if (brandTiltRafRef.current !== null) window.cancelAnimationFrame(brandTiltRafRef.current);
    };
  }, []);

  // Pantau status online/offline untuk menonaktifkan mutasi jaringan tanpa menghapus input
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (initialMode === 'register' || initialMode === 'register-eksternal') {
      setMode('register');
    } else {
      setMode('login');
    }
    setInlineView('form');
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

  // Velocity Tilt 60fps via RAF khusus desktop pointer presisi (0 useState di pointermove)
  const handleBrandCardPointerMove = useCallback((e) => {
    if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    if (
      typeof window === 'undefined' ||
      !window.matchMedia?.('(hover: hover) and (pointer: fine)').matches ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const clientX = e.clientX;
    const clientY = e.clientY;

    if (brandTiltRafRef.current !== null) return;
    brandTiltRafRef.current = window.requestAnimationFrame(() => {
      brandTiltRafRef.current = null;
      const el = brandPreviewRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = (clientX - rect.left) / rect.width;
      const py = (clientY - rect.top) / rect.height;
      const rotY = Math.max(-4, Math.min(4, (px - 0.5) * 8));
      const rotX = Math.max(-4, Math.min(4, (0.5 - py) * 7));
      el.setAttribute('data-tilting', 'true');
      el.style.setProperty('--vtilt-x', `${rotX.toFixed(2)}deg`);
      el.style.setProperty('--vtilt-y', `${rotY.toFixed(2)}deg`);
    });
  }, []);

  const handleBrandCardPointerLeave = useCallback(() => {
    if (brandTiltRafRef.current !== null) {
      window.cancelAnimationFrame(brandTiltRafRef.current);
      brandTiltRafRef.current = null;
    }
    const el = brandPreviewRef.current;
    if (!el) return;
    el.removeAttribute('data-tilting');
    el.style.setProperty('--vtilt-x', '0deg');
    el.style.setProperty('--vtilt-y', '0deg');
  }, []);

  const triggerFailureFeedback = useCallback((msg, focusRef = null) => {
    setErrorMsg(msg);
    setIsShaking(false);
    window.requestAnimationFrame(() => {
      if (isMountedRef.current) setIsShaking(true);
    });
    if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
    shakeTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setIsShaking(false);
    }, 360);
    if (focusRef?.current && typeof focusRef.current.focus === 'function') {
      window.setTimeout(() => focusRef.current?.focus(), 20);
    }
  }, []);

  const completeWithSuccessMorph = useCallback(() => {
    triggerHaptic(10);
    setSubmitMorphState('success');
    if (successTimerRef.current) window.clearTimeout(successTimerRef.current);
    successTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) {
        onLoginSuccess?.();
      }
    }, SUCCESS_MORPH_DELAY_MS);
  }, [onLoginSuccess]);

  const nimValidation = useMemo(() => {
    const clean = normalizeNim(claimNim);
    return {
      hasInput: clean.length > 0,
      valid: clean.length >= 8 && clean.length <= 16,
    };
  }, [claimNim]);

  const codeValidation = useMemo(() => {
    const clean = formatActivationCodeInput(claimCode).replace('-', '');
    return {
      hasInput: clean.length > 0,
      valid: clean.length >= 6 && clean.length <= 8,
    };
  }, [claimCode]);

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
      validateStrongPassword(regPassword, {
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
    if (nextMode === mode && inlineView === 'form') return;
    triggerHaptic(8);
    setPanelDir(nextMode === 'register' ? 'right' : 'left');
    setMode(nextMode);
    setInlineView('form');
    setErrorMsg('');
    setUnconfirmedEmail('');
    setSubmitMorphState('idle');
    if (nextMode === 'register') {
      setSuccessMsg('');
      onModeChange?.('register');
    } else {
      onModeChange?.('login');
    }
  };

  const handleBackToBeranda = () => {
    if (typeof onBackHome === 'function') {
      onBackHome();
      return;
    }
    if (typeof portalCtx?.navigateToRoute === 'function') {
      portalCtx.navigateToRoute('beranda');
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
    if (!isOnline) {
      triggerFailureFeedback('Offline. Periksa koneksi internet.');
      return;
    }
    const targetEmail = normalizeEmail(targetEmailRaw);
    if (!targetEmail || !SAFE_EMAIL_RE.test(targetEmail)) {
      triggerFailureFeedback('Email tidak valid.');
      return;
    }

    const safeRedirectUrl = getSafeAuthRedirectUrl('/');
    if (!isAuthOriginTrusted || !safeRedirectUrl) {
      triggerFailureFeedback('Domain tidak resmi. Pengiriman diblokir.');
      return;
    }

    const throttle = readThrottle();
    if (throttle.resendUntil > Date.now()) {
      const rem = Math.ceil((throttle.resendUntil - Date.now()) / 1000);
      triggerFailureFeedback(`Tunggu ${rem} detik untuk kirim ulang.`);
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
          triggerFailureFeedback(mapSafeAuthError(error, 'Gagal mengirim ulang verifikasi.'));
        }
        return;
      }

      writeThrottle({
        ...throttle,
        resendUntil: Date.now() + RESEND_OTP_COOLDOWN_SECONDS * 1000,
      });
      if (isMountedRef.current) {
        setResendCooldown(RESEND_OTP_COOLDOWN_SECONDS);
        setSuccessMsg(`Kode dikirim ulang ke ${maskEmail(targetEmail)}.`);
      }
    } catch {
      if (isMountedRef.current) triggerFailureFeedback('Gagal mengirim ulang verifikasi.');
    } finally {
      if (isMountedRef.current) setResendingOtp(false);
    }
  };

  // Penalti gagal login seragam (menutup celah brute-force & account enumeration side-channel)
  const recordLoginFailure = useCallback(
    (throttle) => {
      const nextFails = throttle.fails + 1;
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
        logSafeSecurityEvent('login_locked', { durationSec: lockDuration, cycle: nextCycles });
        if (isMountedRef.current) {
          setSubmitMorphState('idle');
          setLoginLockSeconds(lockDuration);
          triggerFailureFeedback(
            `Gagal ${MAX_LOGIN_ATTEMPTS}x. Dikunci ${lockDuration} detik.`,
            loginPwdInputRef
          );
        }
        return;
      }

      writeThrottle({ ...throttle, fails: nextFails });
      logSafeSecurityEvent('login_failed', { attempt: nextFails });
      if (isMountedRef.current) {
        setSubmitMorphState('idle');
        triggerFailureFeedback('Identitas atau kata sandi salah.', loginPwdInputRef);
      }
    },
    [triggerFailureFeedback]
  );

  // ==================== LOGIN REGULER ====================
  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading || submitMorphState === 'success') return;
    setErrorMsg('');
    setSuccessMsg('');
    setUnconfirmedEmail('');

    if (!isOnline) {
      triggerFailureFeedback('Offline. Periksa koneksi internet.');
      return;
    }

    if (!isAuthOriginTrusted) {
      triggerFailureFeedback('Domain tidak resmi. Buka alamat portal resmi.');
      return;
    }

    if (!isSupabaseConfigured) {
      triggerFailureFeedback('Layanan autentikasi belum terkonfigurasi.');
      return;
    }

    const throttle = readThrottle();
    if (throttle.lockUntil > Date.now()) {
      const rem = Math.ceil((throttle.lockUntil - Date.now()) / 1000);
      setLoginLockSeconds(rem);
      triggerFailureFeedback(`Tunggu ${rem} detik sebelum mencoba lagi.`);
      return;
    }

    if (!identifier.trim()) {
      triggerFailureFeedback('Isi username, NIM, atau email.', loginIdInputRef);
      return;
    }

    if (!password) {
      triggerFailureFeedback('Isi kata sandi.', loginPwdInputRef);
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    setSubmitMorphState('loading');
    try {
      const resolvedEmail = await resolveEmailFromIdentifier(identifier);
      if (!resolvedEmail) {
        recordLoginFailure(throttle);
        return;
      }

      const { error } = await supabase.auth.signInWithPassword({
        email: resolvedEmail,
        password,
      });

      if (error) {
        const msg = String(error.message || '').toLowerCase();

        if (msg.includes('email not confirmed')) {
          if (isMountedRef.current) {
            setSubmitMorphState('idle');
            setUnconfirmedEmail(resolvedEmail);
            setInlineView('verify-login');
            setErrorMsg('');
          }
          return;
        }

        recordLoginFailure(throttle);
        return;
      }

      writeThrottle({ ...throttle, fails: 0, lockCycles: 0, lockUntil: 0 });
      if (isMountedRef.current) setLoginLockSeconds(0);

      if (rememberUser) {
        writeRememberedUser(identifier.trim());
      } else {
        removeStorageKey(REMEMBER_USER_KEY);
      }

      completeWithSuccessMorph();
    } catch {
      if (isMountedRef.current) {
        setSubmitMorphState('idle');
        triggerFailureFeedback('Gagal masuk. Periksa koneksi internet.');
      }
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  // ==================== PEMULIHAN KATA SANDI INLINE ====================
  const handleOpenForgotPanel = () => {
    setResetIdentifier(identifier);
    setErrorMsg('');
    setSuccessMsg('');
    setPanelDir('right');
    setInlineView('forgot');
    window.setTimeout(() => resetIdInputRef.current?.focus(), 60);
  };

  const handleForgotPasswordSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || resettingPwd) return;
    setErrorMsg('');
    setSuccessMsg('');

    if (!isOnline) {
      triggerFailureFeedback('Offline. Periksa koneksi internet.');
      return;
    }

    const safeRedirectUrl = getSafeAuthRedirectUrl('/#reset-password');
    if (!isAuthOriginTrusted || !safeRedirectUrl) {
      triggerFailureFeedback('Domain tidak resmi. Permintaan diblokir.');
      return;
    }

    if (!isSupabaseConfigured) {
      triggerFailureFeedback('Layanan autentikasi belum terkonfigurasi.');
      return;
    }

    const throttle = readThrottle();
    if (throttle.resetUntil > Date.now()) {
      const rem = Math.ceil((throttle.resetUntil - Date.now()) / 1000);
      triggerFailureFeedback(`Tunggu ${rem} detik sebelum kirim ulang.`);
      return;
    }

    if (!resetIdentifier.trim()) {
      triggerFailureFeedback('Masukkan username, NIM, atau email.', resetIdInputRef);
      return;
    }

    submittingRef.current = true;
    setResettingPwd(true);
    try {
      const targetEmail = await resolveEmailFromIdentifier(resetIdentifier);
      const neutralNotice = 'Jika akun terdaftar, tautan atur ulang telah dikirim ke email.';

      if (!targetEmail || !SAFE_EMAIL_RE.test(targetEmail)) {
        writeThrottle({
          ...throttle,
          resetUntil: Date.now() + RESET_COOLDOWN_SECONDS * 1000,
        });
        if (isMountedRef.current) {
          setResetCooldown(RESET_COOLDOWN_SECONDS);
          setSuccessMsg(neutralNotice);
        }
        return;
      }

      const { error } = await supabase.auth.resetPasswordForEmail(targetEmail, {
        redirectTo: safeRedirectUrl,
      });
      if (error) {
        if (isMountedRef.current) {
          triggerFailureFeedback(mapSafeAuthError(error, 'Gagal mengirim tautan reset.'));
        }
        return;
      }

      writeThrottle({
        ...throttle,
        resetUntil: Date.now() + RESET_COOLDOWN_SECONDS * 1000,
      });
      if (isMountedRef.current) {
        setResetCooldown(RESET_COOLDOWN_SECONDS);
        setSuccessMsg(neutralNotice);
      }
    } catch {
      if (isMountedRef.current) triggerFailureFeedback('Gagal mengirim tautan reset.');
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

    if (!isOnline) {
      triggerFailureFeedback('Offline. Periksa koneksi internet.');
      return;
    }

    if (!isAuthOriginTrusted) {
      triggerFailureFeedback('Domain tidak resmi. Pendaftaran dinonaktifkan.');
      return;
    }

    if (!isSupabaseConfigured) {
      triggerFailureFeedback('Layanan pendaftaran belum terkonfigurasi.');
      return;
    }

    const throttle = readThrottle();
    if (throttle.claimLockUntil > Date.now()) {
      const rem = Math.ceil((throttle.claimLockUntil - Date.now()) / 1000);
      setClaimLockSeconds(rem);
      triggerFailureFeedback(`Terlalu banyak percobaan. Tunggu ${rem} detik.`);
      return;
    }

    const cleanNim = normalizeNim(claimNim);
    const cleanCode = formatActivationCodeInput(claimCode);

    if (cleanNim.length < 8) {
      triggerFailureFeedback('NIM minimal 8 digit angka.', claimNimInputRef);
      return;
    }

    if (cleanCode.replace('-', '').length < 6) {
      triggerFailureFeedback('Masukkan Kode Aktivasi dari pengurus.', claimCodeInputRef);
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
          triggerFailureFeedback(mapSupabaseError(error, 'Gagal memverifikasi kode.'));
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
          logSafeSecurityEvent('claim_locked', { durationSec: lockDuration });
          if (isMountedRef.current) {
            setClaimLockSeconds(lockDuration);
            triggerFailureFeedback(
              `Terlalu banyak percobaan gagal. Tunggu ${lockDuration} detik.`,
              claimCodeInputRef
            );
          }
          return;
        }
        writeThrottle({ ...throttle, claimFails: nextFails });
        logSafeSecurityEvent('claim_verification_failed', { attempt: nextFails });
        if (isMountedRef.current) {
          triggerFailureFeedback('NIM atau Kode Aktivasi tidak valid.', claimCodeInputRef);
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
        setSuccessMsg('Identitas terverifikasi. Lengkapi data akun.');
      }
    } catch {
      if (isMountedRef.current) triggerFailureFeedback('Koneksi bermasalah. Coba lagi.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  const executeClaimRpc = useCallback(async ({ nim, code, username }) => {
    const { data: claimRes, error: claimErr } = await supabase.rpc('claim_mahasiswa_account', {
      p_nim: normalizeNim(nim),
      p_kode_aktivasi: formatActivationCodeInput(code),
      p_username: username.trim().toLowerCase(),
    });

    if (claimErr) {
      return { ok: false, message: mapSupabaseError(claimErr, 'Gagal menautkan akun.') };
    }
    if (!claimRes?.success) {
      return {
        ok: false,
        code: claimRes?.code || '',
        message: claimRes?.message || 'Verifikasi akun gagal.',
      };
    }
    return { ok: true, data: claimRes };
  }, []);

  // ==================== LANGKAH 2: SIGNUP & KIRIM OTP/EMAIL VERIFIKASI ====================
  const handleCreateAccountSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading || submitMorphState === 'success') return;
    setErrorMsg('');
    setSuccessMsg('');

    if (!isOnline) {
      triggerFailureFeedback('Offline. Periksa koneksi internet.');
      return;
    }

    const safeEmailRedirectUrl = getSafeAuthRedirectUrl('/');
    if (!isAuthOriginTrusted || !safeEmailRedirectUrl) {
      triggerFailureFeedback('Domain tidak resmi. Aktivasi diblokir.');
      return;
    }

    if (!isSupabaseConfigured || !verifiedStudent) {
      triggerFailureFeedback('Verifikasi NIM & Kode Aktivasi dulu.');
      setClaimStep(1);
      return;
    }

    const cleanUsername = regUsername.trim().toLowerCase();
    const cleanEmail = normalizeEmail(regEmail);

    if (!SAFE_USERNAME_RE.test(cleanUsername) || RESERVED_USERNAMES.has(cleanUsername)) {
      triggerFailureFeedback(
        'Username 3–25 karakter (a-z, 0-9, . _ -) dan bukan kata terlarang.',
        regUserInputRef
      );
      return;
    }

    if (!SAFE_EMAIL_RE.test(cleanEmail) || cleanEmail === ADMIN_EMAIL) {
      triggerFailureFeedback('Format email tidak valid.', regEmailInputRef);
      return;
    }

    if (!passwordPolicy?.valid) {
      triggerFailureFeedback(
        'Sandi min. 8 karakter (huruf + angka) dan tidak umum.',
        regPwdInputRef
      );
      return;
    }

    if (regPassword !== regConfirmPassword) {
      triggerFailureFeedback('Konfirmasi sandi tidak cocok.', regConfirmInputRef);
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    setSubmitMorphState('loading');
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
          setSubmitMorphState('idle');
          triggerFailureFeedback(mapSafeAuthError(signUpError, 'Gagal mendaftar. Coba lagi.'));
        }
        return;
      }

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
          if (isMountedRef.current) {
            setSubmitMorphState('idle');
            triggerFailureFeedback(claimed.message);
          }
          return;
        }

        broadcastClaimSuccess();
        completeWithSuccessMorph();
        return;
      }

      const throttle = readThrottle();
      writeThrottle({
        ...throttle,
        resendUntil: Date.now() + RESEND_OTP_COOLDOWN_SECONDS * 1000,
      });

      if (isMountedRef.current) {
        setSubmitMorphState('idle');
        setResendCooldown(RESEND_OTP_COOLDOWN_SECONDS);
        setOtpToken('');
        setClaimStep(3);
        setSuccessMsg(`Kode verifikasi dikirim ke ${maskEmail(cleanEmail)}.`);
      }
    } catch {
      if (isMountedRef.current) {
        setSubmitMorphState('idle');
        triggerFailureFeedback('Gagal mendaftar. Periksa koneksi internet.');
      }
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  // ==================== LANGKAH 3: VERIFIKASI OTP & EKSEKUSI RPC KLAIM ====================
  const handleVerifyOtpAndClaim = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading || submitMorphState === 'success' || !verifiedStudent) {
      return;
    }
    setErrorMsg('');
    setSuccessMsg('');

    if (!isOnline) {
      triggerFailureFeedback('Offline. Periksa koneksi internet.');
      return;
    }

    const cleanEmail = normalizeEmail(regEmail);
    const cleanOtp = otpToken.replace(/\D/g, '').trim();
    const cleanUsername = regUsername.trim().toLowerCase();

    if (cleanOtp.length < 6) {
      triggerFailureFeedback('Masukkan kode OTP 6–8 digit dari email.', otpInputRef);
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    setSubmitMorphState('loading');
    try {
      const { error: otpErr } = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: cleanOtp,
        type: 'signup',
      });

      if (otpErr) {
        if (isMountedRef.current) {
          setSubmitMorphState('idle');
          triggerFailureFeedback(
            mapSafeAuthError(otpErr, 'Kode OTP salah atau kedaluwarsa.'),
            otpInputRef
          );
        }
        return;
      }

      const claimed = await executeClaimRpc({
        nim: verifiedStudent.nim,
        code: claimCode,
        username: cleanUsername,
      });

      if (!claimed.ok) {
        if (isMountedRef.current) {
          setSubmitMorphState('idle');
          triggerFailureFeedback(claimed.message);
        }
        return;
      }

      broadcastClaimSuccess();
      completeWithSuccessMorph();
    } catch {
      if (isMountedRef.current) {
        setSubmitMorphState('idle');
        triggerFailureFeedback('Gagal memverifikasi OTP. Coba lagi.');
      }
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

  const handleCheckEmailLinkConfirmed = async () => {
    if (submittingRef.current || loading || submitMorphState === 'success' || !verifiedStudent) {
      return;
    }
    if (!isOnline) {
      triggerFailureFeedback('Offline. Periksa koneksi internet.');
      return;
    }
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
            triggerFailureFeedback(
              mapSafeAuthError(
                signInErr,
                'Email belum terkonfirmasi. Klik tautan email atau isi OTP.'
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
        if (isMountedRef.current) triggerFailureFeedback(claimed.message);
        return;
      }

      broadcastClaimSuccess();
      completeWithSuccessMorph();
    } catch {
      if (isMountedRef.current) triggerFailureFeedback('Gagal memeriksa status verifikasi.');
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
    !isOnline ||
    !isAuthOriginTrusted ||
    loading ||
    submitMorphState === 'success' ||
    !verifiedStudent ||
    Boolean(usernameStatus && !usernameStatus.ok) ||
    Boolean(emailStatus && !emailStatus.ok) ||
    !passwordPolicy?.valid ||
    regPassword !== regConfirmPassword;

  const currentHeading =
    inlineView === 'forgot'
      ? 'Atur Ulang Sandi'
      : inlineView === 'verify-login' || (mode === 'register' && claimStep === 3)
      ? 'Cek Email'
      : mode === 'login'
      ? 'Masuk'
      : 'Daftar';

  const panelAnimCls =
    panelDir === 'right' ? 'auth-panel-enter-right' : 'auth-panel-enter-left';

  return (
    <div className="max-w-5xl mx-auto py-3 sm:py-6 pt-safe pb-safe animate-fade-in">
      {/* Bar Atas Minimalis */}
      <div className="flex items-center justify-between gap-3 mb-4">
        <button
          type="button"
          onClick={handleBackToBeranda}
          className="btn-ghost min-h-[42px] px-3.5 py-2 text-xs group"
        >
          <ArrowLeft className="w-3.5 h-3.5 text-[var(--accent-royal)] group-hover:-translate-x-0.5 transition-transform" />
          <span>Beranda</span>
        </button>
      </div>

      {/* Wadah Split-Screen Utama */}
      <div
        className={`surface-widget rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 lg:min-h-[540px] ${
          isShaking ? 'auth-shake' : ''
        }`}
      >
        {/* PANEL KIRI — VISUAL BRAND ANCHOR (Menyusut menjadi header banner ringkas di mobile) */}
        <div className="lg:col-span-5 auth-brand-panel p-5 sm:p-6 lg:p-8 flex flex-col justify-between gap-5 lg:gap-8 lg:border-r lg:border-[#25468A]">
          <div aria-hidden="true" className="auth-brand-dotgrid" />

          <div className="relative z-10 flex items-center justify-between gap-3 lg:block lg:space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-[#0EA5E9] via-[#2563EB] to-[#4F46E5] border border-[#7DD3FC]/40 shadow-lg flex items-center justify-center shrink-0">
                <span className="font-mono font-extrabold text-base tracking-tight text-white">
                  SI
                </span>
              </div>
              <div>
                <p className="font-mono text-xs font-extrabold tracking-wider text-[#38BDF8] tabular-nums">
                  {kodeKelas}
                </p>
                <p className="text-[11px] font-semibold text-[#CBD5E1]">
                  {PORTAL_IDENTITY.shortLabel}
                </p>
              </div>
            </div>

            <span className="lg:hidden inline-flex items-center gap-1.5 text-[10.5px] font-bold bg-[#0C2538]/90 text-[#34D399] border border-[#145343] px-2.5 py-1 rounded-full tabular-nums">
              <span className="w-1.5 h-1.5 rounded-full bg-[#34D399]" />
              <span>Semester {aktifSmt}</span>
            </span>
          </div>

          <div className="relative z-10 hidden lg:block">
            <div
              ref={brandPreviewRef}
              onPointerMove={handleBrandCardPointerMove}
              onPointerLeave={handleBrandCardPointerLeave}
              className="auth-preview-glass velocity-tilt-card rounded-2xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-extrabold uppercase tracking-wider text-[#38BDF8] bg-[#0C2538] border border-[#154C73] px-2.5 py-0.5 rounded-full">
                  <ShieldCheck className="w-3 h-3" />
                  <span>Portal Kelas</span>
                </span>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#34D399] tabular-nums">
                  <span className="w-2 h-2 rounded-full bg-[#34D399]" />
                  <span>Semester {aktifSmt}</span>
                </span>
              </div>

              <div className="space-y-1">
                <p className="text-lg font-extrabold tracking-tight text-white">{greeting}</p>
                <p className="text-xs text-[#CBD5E1] leading-relaxed">
                  Jadwal, tugas, dan forum kelas.
                </p>
              </div>

              <div className="pt-3 border-t border-white/10 flex items-center justify-between text-[11px] font-semibold text-[#94A3B8]">
                <span className="font-mono tabular-nums">
                  {kodeKelas} • {PORTAL_IDENTITY.shortLabel}
                </span>
                <span className="text-[#38BDF8]">Aktif</span>
              </div>
            </div>
          </div>

          <p className="relative z-10 hidden lg:block text-[11px] font-semibold text-[#94A3B8]">
            Verifikasi 2 lapis • Khusus mahasiswa terdaftar
          </p>
        </div>

        {/* PANEL KANAN — AREA FORMULIR */}
        <div className="lg:col-span-7 relative flex flex-col bg-transparent">
          <div
            aria-hidden="true"
            className={`h-[2.5px] w-full bg-gradient-to-r ${
              mode === 'register'
                ? 'from-[#059669] via-[#10B981] to-[#38BDF8]'
                : 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]'
            }`}
          />

          <div className="p-5 sm:p-8 space-y-5 flex-1 flex flex-col justify-center">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                  {inlineView === 'forgot' ? (
                    <KeyRound className="w-5 h-5" />
                  ) : inlineView === 'verify-login' || (mode === 'register' && claimStep === 3) ? (
                    <Mail className="w-5 h-5" />
                  ) : mode === 'login' ? (
                    <LogIn className="w-5 h-5" />
                  ) : (
                    <UserPlus className="w-5 h-5" />
                  )}
                </div>
                <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--text-primary)] tracking-tight truncate">
                  {currentHeading}
                </h1>
              </div>

              {typeof onToggleTheme === 'function' && (
                <button
                  type="button"
                  onClick={(e) => onToggleTheme(e)}
                  aria-label={theme === 'dark' ? 'Ganti ke Mode Terang' : 'Ganti ke Mode Gelap'}
                  aria-pressed={theme === 'dark'}
                  title={theme === 'dark' ? 'Mode Terang' : 'Mode Gelap'}
                  className="w-10 h-10 rounded-full bg-transparent hover:bg-[var(--surface-sub)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center active:scale-95 transition-colors duration-150 cursor-pointer shrink-0"
                >
                  {theme === 'dark' ? (
                    <Sun key="sun" className="w-4 h-4 text-[#FBBF24] theme-icon-morph" />
                  ) : (
                    <Moon key="moon" className="w-4 h-4 theme-icon-morph" />
                  )}
                </button>
              )}
            </div>

            {/* Segmented Control Masuk | Daftar dengan Sliding Pill Thumb GPU */}
            {inlineView === 'form' && (
              <div className="segmented-control grid grid-cols-2 w-full" role="tablist">
                <span
                  aria-hidden="true"
                  style={{
                    width: 'calc(50% - 4px)',
                    transform:
                      mode === 'register'
                        ? 'translate3d(calc(100% + 4px), 0, 0)'
                        : 'translate3d(3px, 0, 0)',
                  }}
                  className="sliding-pill-thumb"
                />

                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  onClick={() => switchMode('login')}
                  className={`relative z-10 min-h-[40px] py-2 px-3 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                    mode === 'login'
                      ? 'text-white'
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
                  className={`relative z-10 min-h-[40px] py-2 px-3 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                    mode === 'register'
                      ? 'text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Daftar</span>
                </button>
              </div>
            )}

            {!isOnline && (
              <div
                role="status"
                aria-live="polite"
                className="p-3 rounded-xl badge-warning text-xs font-bold flex items-center gap-2 animate-fade-in"
              >
                <WifiOff className="w-4 h-4 shrink-0" />
                <span>Offline. Sambungkan internet untuk melanjutkan.</span>
              </div>
            )}

            {!isAuthOriginTrusted && (
              <div
                role="alert"
                aria-live="assertive"
                className="p-3 rounded-xl badge-warning text-xs font-bold flex items-center gap-2 animate-fade-in"
              >
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Domain tidak resmi. Autentikasi dinonaktifkan.</span>
              </div>
            )}

            {successMsg && (
              <div
                role="status"
                aria-live="polite"
                className="p-3 rounded-xl badge-success text-xs font-bold flex items-center gap-2 animate-fade-in"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{successMsg}</span>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                aria-live="assertive"
                className="p-3 rounded-xl badge-danger text-xs font-bold flex items-center gap-2 animate-fade-in"
              >
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="py-0.5">
              {/* PANEL INLINE: ATUR ULANG SANDI */}
              {inlineView === 'forgot' ? (
                <form
                  key="forgot-panel"
                  onSubmit={handleForgotPasswordSubmit}
                  className={`space-y-4 ${panelAnimCls}`}
                >
                  <p className="text-xs text-[var(--text-secondary)]">
                    Masukkan username, NIM, atau email terdaftar.
                  </p>

                  <div>
                    <label
                      htmlFor={resetIdFieldId}
                      className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                    >
                      Username / NIM / Email
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        ref={resetIdInputRef}
                        id={resetIdFieldId}
                        type="text"
                        autoComplete="username"
                        enterKeyHint="send"
                        maxLength={80}
                        value={resetIdentifier}
                        onChange={(e) => setResetIdentifier(e.target.value)}
                        placeholder="username / NIM / email"
                        className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-cyan-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={!isOnline || resettingPwd || resetCooldown > 0 || !isAuthOriginTrusted}
                    className="btn-primary tactile-btn min-h-[44px] w-full py-2.5 px-4 text-xs font-extrabold tabular-nums"
                  >
                    {resettingPwd ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                    <span>
                      {resettingPwd
                        ? 'Mengirim...'
                        : resetCooldown > 0
                        ? `Kirim ulang (${resetCooldown}d)`
                        : 'Kirim Tautan'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setPanelDir('left');
                      setInlineView('form');
                      setErrorMsg('');
                      setSuccessMsg('');
                    }}
                    className="btn-ghost min-h-[42px] w-full py-2 px-4 text-xs"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Kembali ke Masuk</span>
                  </button>
                </form>
              ) : inlineView === 'verify-login' ? (
                /* EMAIL BELUM VERIFIKASI */
                <div key="verify-login-card" className={`space-y-4 ${panelAnimCls}`}>
                  <div className="auth-clay-card p-5 text-center space-y-3">
                    <div className="w-12 h-12 clay-icon badge-info flex items-center justify-center mx-auto">
                      <Mail className="w-6 h-6" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-extrabold text-[var(--text-primary)]">
                        Verifikasi Email Diperlukan
                      </p>
                      <p className="text-xs text-[var(--text-secondary)]">
                        Buka tautan verifikasi di{' '}
                        <strong className="text-[var(--text-primary)]">
                          {maskEmail(unconfirmedEmail)}
                        </strong>
                        .
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={!isOnline || resendingOtp || resendCooldown > 0}
                      onClick={() => handleResendVerificationEmail(unconfirmedEmail)}
                      className="btn-primary tactile-btn min-h-[44px] w-full py-2.5 px-4 text-xs font-extrabold tabular-nums"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${resendingOtp ? 'animate-spin' : ''}`} />
                      <span>
                        {resendingOtp
                          ? 'Mengirim...'
                          : resendCooldown > 0
                          ? `Kirim ulang (${resendCooldown}d)`
                          : 'Kirim ulang'}
                      </span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setPanelDir('left');
                      setInlineView('form');
                      setErrorMsg('');
                      setSuccessMsg('');
                    }}
                    className="btn-ghost min-h-[42px] w-full py-2 px-4 text-xs"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Kembali ke Masuk</span>
                  </button>
                </div>
              ) : mode === 'login' ? (
                /* FORM MASUK */
                <form
                  key="login-panel"
                  onSubmit={handleLoginSubmit}
                  className={`space-y-4 ${panelAnimCls}`}
                >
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
                        ref={loginIdInputRef}
                        id={loginIdFieldId}
                        type="text"
                        autoComplete="username"
                        enterKeyHint="next"
                        maxLength={80}
                        value={identifier}
                        onChange={(e) => setIdentifier(e.target.value)}
                        placeholder="username / NIM / email"
                        className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-cyan-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
                        ref={loginPwdInputRef}
                        id={loginPwdFieldId}
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        enterKeyHint="go"
                        maxLength={128}
                        value={password}
                        onKeyUp={handlePasswordKeyEvent}
                        onKeyDown={handlePasswordKeyEvent}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Kata sandi"
                        className="w-full min-h-[44px] pl-10 pr-12 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-cyan-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="w-10 h-10 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer transition-colors duration-150"
                        aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                      >
                        <MorphEyeIcon visible={showPassword} />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <label className="min-h-[36px] inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] font-semibold cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={rememberUser}
                        onChange={(e) => setRememberUser(e.target.checked)}
                        className="w-4 h-4 rounded border-[var(--border-strong)] accent-[var(--accent-royal)] focus:ring-[var(--accent-royal)]"
                      />
                      <span>Ingat akun</span>
                    </label>

                    <button
                      type="button"
                      disabled={!isAuthOriginTrusted}
                      onClick={handleOpenForgotPanel}
                      className="min-h-[36px] text-xs font-bold text-[var(--accent-royal)] hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <KeyRound className="w-3 h-3" />
                      <span>Lupa sandi?</span>
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={
                      !isOnline ||
                      loading ||
                      submitMorphState === 'success' ||
                      loginLockSeconds > 0 ||
                      !isAuthOriginTrusted
                    }
                    className={`${
                      submitMorphState === 'success' ? 'btn-success' : 'btn-primary'
                    } tactile-btn min-h-[44px] w-full py-2.5 px-4 text-xs font-extrabold tabular-nums`}
                  >
                    {submitMorphState === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 btn-morph-check" />
                    ) : loading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <LogIn className="w-4 h-4" />
                    )}
                    <span>
                      {submitMorphState === 'success'
                        ? 'Berhasil'
                        : loginLockSeconds > 0
                        ? `Terkunci (${loginLockSeconds}d)`
                        : loading
                        ? 'Memproses...'
                        : 'Masuk'}
                    </span>
                  </button>
                </form>
              ) : (
                /* FORM DAFTAR (KLAIM AKUN 2 LAPIS) */
                <div key="register-panel" className={`space-y-4 ${panelAnimCls}`}>
                  <div className="grid grid-cols-2 gap-2">
                    <div
                      className={`px-3 py-2 rounded-xl border text-[11px] font-extrabold flex items-center gap-2 ${
                        claimStep === 1 ? 'badge-royal' : 'badge-success'
                      }`}
                    >
                      <span className="w-5 h-5 rounded-full bg-[var(--surface-1)] border border-current inline-flex items-center justify-center text-[10px] tabular-nums">
                        1
                      </span>
                      <span className="truncate">NIM &amp; Kode</span>
                    </div>
                    <div
                      className={`px-3 py-2 rounded-xl border text-[11px] font-extrabold flex items-center gap-2 ${
                        claimStep >= 2
                          ? 'badge-royal'
                          : 'bg-[var(--surface-sub)] border-[var(--border-widget)] text-[var(--text-muted)]'
                      }`}
                    >
                      <span className="w-5 h-5 rounded-full bg-[var(--surface-1)] border border-current inline-flex items-center justify-center text-[10px] tabular-nums">
                        2
                      </span>
                      <span className="truncate">
                        {claimStep === 3 ? 'Verifikasi Email' : 'Akun & Sandi'}
                      </span>
                    </div>
                  </div>

                  {/* LANGKAH 1: VERIFIKASI NIM + KODE AKTIVASI */}
                  {claimStep === 1 && (
                    <form onSubmit={handleVerifyActivationCode} className="space-y-3.5 animate-fade-in">
                      <p className="text-xs text-[var(--text-secondary)]">
                        Masukkan NIM dan Kode Aktivasi dari pengurus kelas.
                      </p>

                      <div>
                        <label
                          htmlFor={claimNimFieldId}
                          className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                        >
                          NIM
                        </label>
                        <div className="relative">
                          <Hash className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={claimNimInputRef}
                            id={claimNimFieldId}
                            type="text"
                            inputMode="numeric"
                            autoComplete="off"
                            enterKeyHint="next"
                            maxLength={16}
                            value={claimNim}
                            onChange={(e) => setClaimNim(normalizeNim(e.target.value))}
                            placeholder="25101170xxxx"
                            className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm font-mono font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-cyan-border)] focus:border-[var(--accent-royal)] transition-colors duration-150 tabular-nums"
                          />
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor={claimCodeFieldId}
                          className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                        >
                          Kode Aktivasi
                        </label>
                        <div className="relative">
                          <KeyRound className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={claimCodeInputRef}
                            id={claimCodeFieldId}
                            type="text"
                            autoComplete="off"
                            enterKeyHint="go"
                            maxLength={9}
                            value={claimCode}
                            onChange={(e) => setClaimCode(formatActivationCodeInput(e.target.value))}
                            placeholder="XXXX-XXXX"
                            className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm font-mono font-extrabold tracking-widest uppercase text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-cyan-border)] focus:border-[var(--accent-royal)] transition-colors duration-150 tabular-nums"
                          />
                        </div>
                      </div>

                      {(nimValidation.hasInput || codeValidation.hasInput) && (
                        <div className="flex flex-wrap gap-1.5 text-[10.5px] font-bold">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${
                              nimValidation.valid
                                ? 'badge-success'
                                : 'bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)]'
                            }`}
                          >
                            <Check className="w-3 h-3" />
                            <span>NIM 8–16 digit</span>
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${
                              codeValidation.valid
                                ? 'badge-success'
                                : 'bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)]'
                            }`}
                          >
                            <Check className="w-3 h-3" />
                            <span>Format Kode</span>
                          </span>
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={
                          !isOnline ||
                          loading ||
                          claimLockSeconds > 0 ||
                          !isAuthOriginTrusted ||
                          !nimValidation.valid ||
                          !codeValidation.valid
                        }
                        className="btn-primary tactile-btn min-h-[44px] w-full py-2.5 px-4 text-xs font-extrabold tabular-nums"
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
                            : 'Lanjutkan'}
                        </span>
                      </button>
                    </form>
                  )}

                  {/* LANGKAH 2: NAMA RESMI READ-ONLY + USERNAME, EMAIL & SANDI */}
                  {claimStep === 2 && verifiedStudent && (
                    <form onSubmit={handleCreateAccountSubmit} className="space-y-3.5 animate-fade-in">
                      <div className="surface-sub p-3.5 rounded-xl flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <BadgeCheck className="w-5 h-5 text-[var(--status-success-text)] shrink-0" />
                          <div className="min-w-0">
                            <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                              {verifiedStudent.nama}
                            </p>
                            <span className="badge-indigo inline-block text-[10.5px] font-mono font-bold px-2 py-0.2 rounded-md mt-0.5 tabular-nums">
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
                          className="btn-ghost min-h-[36px] px-3 py-1.5 text-[11px] shrink-0"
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
                            className="text-[10.5px] font-extrabold text-[var(--accent-royal)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                          >
                            <Sparkles className="w-2.5 h-2.5" />
                            <span>Saran</span>
                          </button>
                        </div>
                        <div className="relative">
                          <User className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={regUserInputRef}
                            id={regUserFieldId}
                            type="text"
                            autoComplete="username"
                            enterKeyHint="next"
                            maxLength={25}
                            value={regUsername}
                            onChange={(e) => setRegUsername(e.target.value.replace(/\s+/g, ''))}
                            placeholder="username"
                            className="w-full min-h-[44px] pl-10 pr-3 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-cyan-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                          />
                        </div>
                        {usernameStatus && (
                          <p
                            className={`text-[10px] font-bold mt-1 ${
                              usernameStatus.ok
                                ? 'text-[var(--status-success-text)]'
                                : 'text-[var(--status-danger-text)]'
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
                          Email Aktif
                        </label>
                        <div className="relative">
                          <Mail className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={regEmailInputRef}
                            id={regEmailFieldId}
                            type="email"
                            inputMode="email"
                            autoComplete="email"
                            enterKeyHint="next"
                            maxLength={100}
                            value={regEmail}
                            onChange={(e) => setRegEmail(e.target.value)}
                            placeholder="nama@email.com"
                            className={`w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors duration-150 ${
                              emailStatus && !emailStatus.ok
                                ? 'border-[var(--status-danger-text)] focus:ring-[var(--status-danger-border)]'
                                : 'border-[var(--border-strong)] focus:ring-[var(--accent-cyan-border)] focus:border-[var(--accent-royal)]'
                            }`}
                          />
                        </div>
                        {emailStatus && (
                          <p
                            className={`text-[10px] font-bold mt-1 ${
                              emailStatus.ok
                                ? 'text-[var(--status-success-text)]'
                                : 'text-[var(--status-danger-text)]'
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
                            ref={regPwdInputRef}
                            id={regPwdFieldId}
                            type={showRegPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            enterKeyHint="next"
                            maxLength={128}
                            value={regPassword}
                            onChange={(e) => setRegPassword(e.target.value)}
                            placeholder="Min. 8 karakter (huruf + angka)"
                            className="w-full min-h-[44px] pl-10 pr-12 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-cyan-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                          />
                          <button
                            type="button"
                            onClick={() => setShowRegPassword((prev) => !prev)}
                            className="w-10 h-10 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer transition-colors duration-150"
                            aria-label={
                              showRegPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'
                            }
                          >
                            <MorphEyeIcon visible={showRegPassword} />
                          </button>
                        </div>

                        {passwordPolicy && (
                          <div className="mt-2 space-y-2">
                            <div
                              className="grid grid-cols-4 gap-1.5"
                              role="progressbar"
                              aria-valuenow={passwordPolicy.level}
                              aria-valuemin={0}
                              aria-valuemax={4}
                              aria-label="Kekuatan kata sandi"
                            >
                              {STRENGTH_SEGMENT_COLORS.map((colorCls, idx) => (
                                <span
                                  key={colorCls}
                                  className={`h-1.5 rounded-full transition-colors duration-150 ${
                                    idx < passwordPolicy.level ? colorCls : 'bg-[var(--bg-muted)]'
                                  }`}
                                />
                              ))}
                            </div>

                            <div className="flex flex-wrap gap-1 text-[10px] font-bold">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${
                                  passwordPolicy.checks.minLen
                                    ? 'badge-success'
                                    : 'bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)]'
                                }`}
                              >
                                <Check className="w-2.5 h-2.5" />
                                <span>8+ Karakter</span>
                              </span>
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${
                                  passwordPolicy.checks.hasLetter
                                    ? 'badge-success'
                                    : 'bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)]'
                                }`}
                              >
                                <Check className="w-2.5 h-2.5" />
                                <span>Huruf</span>
                              </span>
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${
                                  passwordPolicy.checks.hasNumber
                                    ? 'badge-success'
                                    : 'bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)]'
                                }`}
                              >
                                <Check className="w-2.5 h-2.5" />
                                <span>Angka</span>
                              </span>
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${
                                  passwordPolicy.checks.hasUpperOrSymbol
                                    ? 'badge-success'
                                    : 'bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)]'
                                }`}
                              >
                                <Check className="w-2.5 h-2.5" />
                                <span>Kapital / Simbol</span>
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
                            Konfirmasi Kata Sandi
                          </label>
                          {passwordsMatch !== null && (
                            <span
                              className={`text-[10px] font-extrabold ${
                                passwordsMatch
                                  ? 'text-[var(--status-success-text)]'
                                  : 'text-[var(--status-danger-text)]'
                              }`}
                            >
                              {passwordsMatch ? 'Cocok' : 'Tidak cocok'}
                            </span>
                          )}
                        </div>
                        <div className="relative">
                          <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={regConfirmInputRef}
                            id={regConfirmFieldId}
                            type={showRegConfirm ? 'text' : 'password'}
                            autoComplete="new-password"
                            enterKeyHint="done"
                            maxLength={128}
                            value={regConfirmPassword}
                            onChange={(e) => setRegConfirmPassword(e.target.value)}
                            placeholder="Ulangi kata sandi"
                            className={`w-full min-h-[44px] pl-10 pr-12 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors duration-150 ${
                              passwordsMatch === false
                                ? 'border-[var(--status-danger-text)] focus:ring-[var(--status-danger-border)]'
                                : 'border-[var(--border-strong)] focus:ring-[var(--accent-cyan-border)] focus:border-[var(--accent-royal)]'
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() => setShowRegConfirm((prev) => !prev)}
                            className="w-10 h-10 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer transition-colors duration-150"
                            aria-label={
                              showRegConfirm
                                ? 'Sembunyikan konfirmasi sandi'
                                : 'Tampilkan konfirmasi sandi'
                            }
                          >
                            <MorphEyeIcon visible={showRegConfirm} />
                          </button>
                        </div>
                      </div>

                      <button
                        type="submit"
                        disabled={isStep2SubmitBlocked}
                        className="btn-primary tactile-btn min-h-[44px] w-full py-2.5 px-4 text-xs font-extrabold mt-1"
                      >
                        {submitMorphState === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 btn-morph-check" />
                        ) : loading ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Send className="w-4 h-4" />
                        )}
                        <span>
                          {submitMorphState === 'success'
                            ? 'Berhasil'
                            : loading
                            ? 'Mengirim...'
                            : 'Daftar & Verifikasi'}
                        </span>
                      </button>
                    </form>
                  )}

                  {/* LANGKAH 3: VERIFIKASI OTP */}
                  {claimStep === 3 && verifiedStudent && (
                    <form onSubmit={handleVerifyOtpAndClaim} className="space-y-4 animate-fade-in">
                      <div className="auth-clay-card p-4 sm:p-5 text-center space-y-2.5">
                        <div className="w-12 h-12 clay-icon badge-info flex items-center justify-center mx-auto">
                          <Mail className="w-6 h-6" />
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                          Masukkan OTP dari{' '}
                          <strong className="text-[var(--text-primary)]">
                            {maskEmail(regEmail)}
                          </strong>
                          , atau klik tautan email lalu tekan <strong>Cek Status</strong>.
                        </p>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label
                            htmlFor={otpFieldId}
                            className="block text-xs font-bold text-[var(--text-secondary)]"
                          >
                            Kode OTP
                          </label>
                          <button
                            type="button"
                            disabled={!isOnline || resendingOtp || resendCooldown > 0}
                            onClick={() => handleResendVerificationEmail(regEmail)}
                            className="min-h-[34px] text-[11px] font-extrabold text-[var(--accent-royal)] hover:underline disabled:text-[var(--text-muted)] disabled:cursor-not-allowed cursor-pointer tabular-nums"
                          >
                            {resendingOtp
                              ? 'Mengirim...'
                              : resendCooldown > 0
                              ? `Kirim ulang (${resendCooldown}d)`
                              : 'Kirim ulang'}
                          </button>
                        </div>
                        <input
                          ref={otpInputRef}
                          id={otpFieldId}
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          enterKeyHint="done"
                          maxLength={8}
                          value={otpToken}
                          onChange={(e) => setOtpToken(e.target.value.replace(/\D/g, '').slice(0, 8))}
                          placeholder="123456"
                          className="w-full min-h-[48px] px-4 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-center font-mono text-lg tracking-widest font-extrabold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-cyan-border)] focus:border-[var(--accent-royal)] transition-colors duration-150 tabular-nums"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={
                          !isOnline ||
                          loading ||
                          submitMorphState === 'success' ||
                          otpToken.trim().length < 6
                        }
                        className="btn-success tactile-btn min-h-[44px] w-full py-2.5 px-4 text-xs font-extrabold"
                      >
                        {submitMorphState === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 btn-morph-check" />
                        ) : loading ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-4 h-4" />
                        )}
                        <span>
                          {submitMorphState === 'success'
                            ? 'Akun Aktif'
                            : loading
                            ? 'Memverifikasi...'
                            : 'Verifikasi & Aktifkan'}
                        </span>
                      </button>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <button
                          type="button"
                          disabled={!isOnline || loading}
                          onClick={handleCheckEmailLinkConfirmed}
                          className="btn-ghost min-h-[42px] flex-1 py-2 px-3 text-xs"
                        >
                          <RefreshCw className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                          <span>Cek Status</span>
                        </button>

                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => {
                            setClaimStep(2);
                            setErrorMsg('');
                            setSuccessMsg('');
                          }}
                          className="btn-ghost min-h-[42px] py-2 px-3 text-xs"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          <span>Kembali</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}