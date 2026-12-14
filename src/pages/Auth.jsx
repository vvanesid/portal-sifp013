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
  BadgeCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  Hash,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  Mail,
  RefreshCw,
  Search,
  ShieldCheck,
  User,
  UserPlus,
  X,
} from 'lucide-react';

const ADMIN_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);
const LOGIN_THROTTLE_KEY = 'sifp013_auth_throttle_v2';
const ROSTER_CACHE_KEY = 'sifp013_mhs_roster_v5';
const ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v4';
const MAX_FAILED_ATTEMPTS = 5;
const BASE_LOCKOUT_MS = 30 * 1000;
const RESET_COOLDOWN_MS = 60 * 1000;

// Tanpa karakter '%' untuk mencegah wildcard pada filter ilike PostgREST
const SAFE_EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const SAFE_USERNAME_RE = /^[a-z0-9_.-]{3,25}$/;
const SAFE_IDENTIFIER_RE = /^[a-z0-9_.-]{2,30}$/;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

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
    .trim();
}

function normalizeText(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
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

function isInternalMember(row) {
  if (!row || typeof row !== 'object') return false;
  const nimStr = String(row.nim || '').trim().toUpperCase();
  return !nimStr.startsWith('EXT-') && Boolean(String(row.nama || '').trim());
}

function hasRegisteredAccount(row) {
  if (!row || typeof row !== 'object') return false;
  if (typeof row.hasAccount === 'boolean') return row.hasAccount;
  return Boolean(String(row.userId || '').trim());
}

function normalizeStudentPublicRow(row) {
  if (
    !row ||
    typeof row !== 'object' ||
    Array.isArray(row) ||
    row.id === undefined ||
    row.id === null
  ) {
    return null;
  }
  const nama = sanitizePlainText(row.nama || '', { maxLen: 140 });
  if (!nama) return null;
  return {
    id: row.id,
    nim: sanitizePlainText(row.nim ?? '', { maxLen: 40 }),
    nama,
    nickname: sanitizePlainText(row.nickname || '', { maxLen: 40 }),
    username: sanitizePlainText(row.username || '', { maxLen: 40 }),
    hasAccount: hasRegisteredAccount(row),
  };
}

function readThrottleState() {
  if (typeof sessionStorage === 'undefined') {
    return { fails: 0, lockCycles: 0, lockUntil: 0, lastResetAt: 0 };
  }
  try {
    const rawStr = sessionStorage.getItem(LOGIN_THROTTLE_KEY);
    if (!rawStr) {
      return { fails: 0, lockCycles: 0, lockUntil: 0, lastResetAt: 0 };
    }
    const raw = JSON.parse(rawStr, (key, value) =>
      FORBIDDEN_JSON_KEYS.has(key) ? undefined : value
    );
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return {
        fails: Number(raw.fails) || 0,
        lockCycles: Number(raw.lockCycles) || 0,
        lockUntil: Number(raw.lockUntil) || 0,
        lastResetAt: Number(raw.lastResetAt) || 0,
      };
    }
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
  return { fails: 0, lockCycles: 0, lockUntil: 0, lastResetAt: 0 };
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
    return 'Email sudah terdaftar.';
  }
  if (msg.includes('email not confirmed')) {
    return 'Email belum diverifikasi. Cek kotak masuk.';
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
  const regNimFieldId = useId();
  const regUserFieldId = useId();
  const regEmailFieldId = useId();
  const regPwdFieldId = useId();

  const [mode, setMode] = useState('login');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [cooldownSec, setCooldownSec] = useState(0);

  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPwd, setShowLoginPwd] = useState(false);

  const [mahasiswaList, setMahasiswaList] = useState([]);
  const [availableRpcIds, setAvailableRpcIds] = useState(null);
  const [loadingList, setLoadingList] = useState(false);
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [dropdownSearch, setDropdownSearch] = useState('');

  const [regNim, setRegNim] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPwd, setShowRegPwd] = useState(false);

  const dropdownRef = useRef(null);
  const searchInputRef = useRef(null);
  const submittingRef = useRef(false);
  const fetchSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const syncCooldown = () => {
      const { lockUntil } = readThrottleState();
      const rem = Math.max(0, Math.ceil((lockUntil - Date.now()) / 1000));
      setCooldownSec(rem);
    };
    syncCooldown();
    const timer = window.setInterval(syncCooldown, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // UU PDP & Dokumen 2: Muat atribut publik valid (tanpa email) + RPC get_available_students
  const loadMahasiswa = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;
    setLoadingList(true);

    try {
      const [mhsRes, rpcRes] = await Promise.all([
        supabase
          .from('mahasiswa')
          .select('id, nim, nama, nickname, username, userId')
          .order('nama', { ascending: true }),
        supabase.rpc('get_available_students'),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        setAvailableRpcIds(new Set(rpcRes.data.map((r) => String(r.id))));
      } else {
        setAvailableRpcIds(null);
      }

      if (!mhsRes.error && Array.isArray(mhsRes.data)) {
        setMahasiswaList(mhsRes.data.map(normalizeStudentPublicRow).filter(Boolean));
      } else if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        setMahasiswaList(
          rpcRes.data
            .map((row) =>
              normalizeStudentPublicRow({
                id: row.id,
                nim: row.nim,
                nama: row.nama,
                hasAccount: false,
              })
            )
            .filter(Boolean)
        );
      }
    } catch {
      // Pertahankan daftar terakhir saat koneksi bermasalah
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoadingList(false);
      }
    }
  }, []);

  useEffect(() => {
    loadMahasiswa();
  }, [loadMahasiswa]);

  useEffect(() => {
    const handleOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  useEffect(() => {
    if (!dropdownOpen) return undefined;
    const focusTimer = window.setTimeout(() => searchInputRef.current?.focus(), 35);
    return () => window.clearTimeout(focusTimer);
  }, [dropdownOpen]);

  const { registeredNimSet, takenUsernames } = useMemo(() => {
    const nimSet = new Set();
    const userSet = new Set(['admin', 'administrator', 'sifp013', 'moderator', 'root', 'system']);

    for (let i = 0; i < mahasiswaList.length; i += 1) {
      const m = mahasiswaList[i];
      if (!isInternalMember(m)) continue;

      const claimedByRpc =
        availableRpcIds instanceof Set ? !availableRpcIds.has(String(m.id)) : false;

      if (hasRegisteredAccount(m) || claimedByRpc) {
        const nim = normalizeNim(m.nim);
        if (nim) nimSet.add(nim);
        const u = String(m.username || '').trim().toLowerCase();
        const n = String(m.nickname || '').trim().toLowerCase();
        if (u) userSet.add(u);
        if (n) userSet.add(n);
      }
    }
    return { registeredNimSet: nimSet, takenUsernames: userSet };
  }, [mahasiswaList, availableRpcIds]);

  const availableStudents = useMemo(() => {
    return mahasiswaList.filter((m) => {
      if (!isInternalMember(m)) return false;
      if (hasRegisteredAccount(m)) return false;
      if (availableRpcIds instanceof Set && !availableRpcIds.has(String(m.id))) {
        return false;
      }
      const nim = normalizeNim(m.nim);
      if (nim && registeredNimSet.has(nim)) return false;
      return true;
    });
  }, [mahasiswaList, availableRpcIds, registeredNimSet]);

  useEffect(() => {
    if (!selectedStudent) return;
    const stillAvailable = availableStudents.some(
      (s) => String(s.id) === String(selectedStudent.id)
    );
    if (!stillAvailable) {
      setSelectedStudent(null);
      setRegNim('');
    }
  }, [availableStudents, selectedStudent]);

  const filteredStudents = useMemo(() => {
    const q = normalizeText(dropdownSearch);
    const qDigits = normalizeNim(dropdownSearch);
    if (!q) return availableStudents;
    return availableStudents.filter((m) => {
      const nama = normalizeText(m.nama);
      const nim = normalizeNim(m.nim);
      return nama.includes(q) || (qDigits && nim.includes(qDigits)) || nim.includes(q);
    });
  }, [availableStudents, dropdownSearch]);

  const passwordStrength = useMemo(() => {
    if (!regPassword) return null;
    const lower = regPassword.toLowerCase();
    if (WEAK_PASSWORDS.has(lower)) {
      return { label: 'Terlalu umum', cls: 'text-rose-600' };
    }
    const hasLen = regPassword.length >= 8;
    const hasLetter = /[A-Za-z]/.test(regPassword);
    const hasDigit = /\d/.test(regPassword);
    const hasSymbol = /[^A-Za-z0-9]/.test(regPassword);
    const score = [hasLen, hasLetter, hasDigit, hasSymbol].filter(Boolean).length;
    if (score >= 4) return { label: 'Kuat', cls: 'text-emerald-700' };
    if (hasLen && hasLetter && hasDigit) return { label: 'Standar', cls: 'text-[#0369A1]' };
    return { label: 'Lemah', cls: 'text-rose-600' };
  }, [regPassword]);

  const switchMode = (targetMode) => {
    setMode(targetMode);
    setErrorMsg('');
    setSuccessMsg('');
    setDropdownOpen(false);
    if (targetMode === 'register' && mahasiswaList.length === 0) {
      loadMahasiswa();
    }
  };

  const handleSelectStudent = (student) => {
    setSelectedStudent(student);
    setRegNim(normalizeNim(student.nim) || String(student.nim || '').trim());
    setDropdownOpen(false);
    setDropdownSearch('');
    setErrorMsg('');
  };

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

  const handleLogin = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading) return;
    setErrorMsg('');
    setSuccessMsg('');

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
          const msg = String(authError.message || '').toLowerCase();
          setErrorMsg(
            msg.includes('email not confirmed')
              ? 'Email belum diverifikasi. Cek kotak masuk.'
              : 'Identitas atau kata sandi salah.'
          );
        }
        return;
      }

      writeThrottleState({
        fails: 0,
        lockCycles: 0,
        lockUntil: 0,
        lastResetAt: throttle.lastResetAt,
      });
      onLoginSuccess?.();
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal masuk. Periksa koneksi internet.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) setLoading(false);
    }
  };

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

    if (!isSupabaseConfigured) {
      setErrorMsg('Layanan pendaftaran belum terkonfigurasi.');
      return;
    }

    const usernameClean = regUsername.trim().toLowerCase().replace(/\s+/g, '');
    const emailClean = normalizeEmail(regEmail);

    if (!selectedStudent || !usernameClean || !emailClean || !regPassword) {
      setErrorMsg('Lengkapi seluruh kolom.');
      return;
    }

    if (!SAFE_USERNAME_RE.test(usernameClean)) {
      setErrorMsg('Username 3–25 karakter (a-z, 0-9, . _ -).');
      return;
    }

    if (takenUsernames.has(usernameClean)) {
      setErrorMsg('Username sudah terpakai.');
      return;
    }

    if (!SAFE_EMAIL_RE.test(emailClean)) {
      setErrorMsg('Format email tidak valid.');
      return;
    }

    if (emailClean === ADMIN_EMAIL) {
      setErrorMsg('Email sudah digunakan.');
      return;
    }

    const pwdError = validateStrongPassword(regPassword, {
      nim: regNim,
      username: usernameClean,
    });
    if (pwdError) {
      setErrorMsg(pwdError);
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const { data: freshTarget, error: targetErr } = await supabase
        .from('mahasiswa')
        .select('id, nim, nama, nickname, username, email, userId')
        .eq('id', selectedStudent.id)
        .maybeSingle();

      if (targetErr || !freshTarget) {
        if (isMountedRef.current) setErrorMsg('Data mahasiswa tidak ditemukan. Muat ulang.');
        return;
      }

      if (hasRegisteredAccount(freshTarget)) {
        await loadMahasiswa();
        if (isMountedRef.current) {
          setSelectedStudent(null);
          setRegNim('');
          setErrorMsg('NIM sudah aktif. Silakan masuk.');
        }
        return;
      }

      const targetNim = normalizeNim(freshTarget.nim || selectedStudent.nim);

      const { data: duplicateRows } = await supabase
        .from('mahasiswa')
        .select('id, email, username, nickname, nim, userId')
        .or(
          `email.ilike."${emailClean}",username.eq."${usernameClean}",nickname.eq."${usernameClean}"`
        );

      if (Array.isArray(duplicateRows)) {
        const emailTaken = duplicateRows.some(
          (m) =>
            String(m.id) !== String(freshTarget.id) &&
            normalizeEmail(m.email) === emailClean
        );
        if (emailTaken) {
          if (isMountedRef.current) setErrorMsg('Email sudah terdaftar.');
          return;
        }

        const usernameTaken = duplicateRows.some(
          (m) =>
            String(m.id) !== String(freshTarget.id) &&
            (String(m.username || '').trim().toLowerCase() === usernameClean ||
              String(m.nickname || '').trim().toLowerCase() === usernameClean)
        );
        if (usernameTaken) {
          if (isMountedRef.current) setErrorMsg('Username sudah terpakai.');
          return;
        }
      }

      const { data: authData, error: signUpErr } = await supabase.auth.signUp({
        email: emailClean,
        password: regPassword,
        options: {
          emailRedirectTo: safeEmailRedirectUrl,
          data: {
            nama: freshTarget.nama,
            nickname: usernameClean,
            username: usernameClean,
            nim: targetNim || freshTarget.nim,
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

      const newUserId = authData?.user?.id || null;
      if (newUserId && freshTarget.id !== null && freshTarget.id !== undefined) {
        const { error: updateErr } = await supabase
          .from('mahasiswa')
          .update({
            userId: newUserId,
            username: usernameClean,
            nickname: usernameClean,
            email: emailClean,
          })
          .eq('id', freshTarget.id);

        if (updateErr) {
          const errCode = String(updateErr.code || '');
          if (isMountedRef.current) {
            setErrorMsg(
              errCode === '23505'
                ? 'Email atau username sudah digunakan.'
                : 'Gagal menautkan akun. Hubungi admin kelas.'
            );
          }
          return;
        }
      }

      removeStorageKey(ROSTER_CACHE_KEY);
      removeStorageKey(ANGGOTA_CACHE_KEY);
      await loadMahasiswa();

      emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
      window.dispatchEvent(new Event('sifp013-roster-updated'));
      showAlert?.('Aktivasi akun berhasil.', 'sukses');

      if (authData?.session) {
        onLoginSuccess?.();
      } else if (isMountedRef.current) {
        setSelectedStudent(null);
        setRegNim('');
        setRegUsername('');
        setRegEmail('');
        setRegPassword('');
        setLoginUsername(usernameClean);
        setSuccessMsg('Akun aktif. Silakan masuk.');
        switchMode('login');
      }
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal aktivasi akun. Periksa koneksi internet.');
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
        if (isMountedRef.current) setErrorMsg('Akun tidak ditemukan.');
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
      <div className="max-w-md w-full card-elevated rounded-2xl overflow-hidden border border-[#D3E1F0] bg-white shadow-lg animate-fade-in">
        <div className="bg-gradient-to-br from-[#060A14] via-[#0A1326] to-[#111E38] px-8 py-6 text-center border-b border-[#38BDF8]/35">
          <span className="inline-flex items-center gap-1 text-[10px] bg-[#38BDF8]/15 text-[#7DD3FC] border border-[#38BDF8]/40 px-2.5 py-0.5 rounded-full font-extrabold tracking-wider mb-2">
            <ShieldCheck className="w-3 h-3 text-[#38BDF8]" />
            <span>03SIFP013 • UNPAM</span>
          </span>
          <h2 className="text-2xl font-extrabold text-white tracking-tight">Portal SIFP013</h2>
          <p className="mt-1 text-xs text-[#94A3B8]">
            {mode === 'login' ? 'Masuk Akun' : 'Aktivasi Akun'}
          </p>
        </div>

        <div className="p-7">
          {!isAuthOriginTrusted && (
            <div
              role="alert"
              className="bg-amber-50 border border-amber-200 text-amber-800 px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-start gap-2 mb-4"
            >
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>Domain tidak resmi. Autentikasi dinonaktifkan demi keamanan.</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="bg-rose-50 border border-rose-200 text-rose-700 px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-start gap-2 mb-4"
            >
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-start gap-2 mb-4"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {mode === 'login' ? (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label
                  htmlFor={loginUserFieldId}
                  className="block text-xs font-bold text-[#0B1324] mb-1"
                >
                  Username / NIM / Email
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={loginUserFieldId}
                    type="text"
                    autoComplete="username"
                    maxLength={80}
                    value={loginUsername}
                    onChange={(e) => setLoginUsername(e.target.value)}
                    className="w-full pl-10 pr-3.5 py-2.5 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-[#0B1324] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] text-sm"
                    placeholder="username / NIM / email"
                  />
                </div>
              </div>
              <div>
                <label
                  htmlFor={loginPwdFieldId}
                  className="block text-xs font-bold text-[#0B1324] mb-1"
                >
                  Kata Sandi
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={loginPwdFieldId}
                    type={showLoginPwd ? 'text' : 'password'}
                    autoComplete="current-password"
                    maxLength={128}
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    className="w-full pl-10 pr-10 py-2.5 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-[#0B1324] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] text-sm"
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPwd((prev) => !prev)}
                    aria-label={showLoginPwd ? 'Sembunyikan sandi' : 'Lihat sandi'}
                    className="text-[#64748B] hover:text-[#0B1324] absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer"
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
                  className="text-xs text-[#0369A1] hover:text-[#0B1324] hover:underline font-bold inline-flex items-center gap-1 cursor-pointer transition disabled:opacity-50"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>Lupa sandi?</span>
                </button>
              </div>
              <button
                type="submit"
                disabled={loading || cooldownSec > 0 || !isAuthOriginTrusted}
                className="w-full flex justify-center items-center gap-2 py-2.5 px-4 text-xs font-extrabold rounded-xl text-[#7DD3FC] bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] border border-[#38BDF8]/45 transition disabled:opacity-60 cursor-pointer shadow-sm"
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
                ) : (
                  <LogIn className="w-4 h-4 text-[#38BDF8]" />
                )}
                <span>
                  {cooldownSec > 0
                    ? `Tunggu ${cooldownSec}d`
                    : loading
                    ? 'Memproses...'
                    : 'Masuk'}
                </span>
              </button>
              <p className="text-center text-xs text-[#64748B] pt-1">
                Belum aktivasi?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className="text-[#0369A1] hover:text-[#0B1324] font-extrabold hover:underline cursor-pointer transition"
                >
                  Daftar
                </button>
              </p>
            </form>
          ) : (
            <form onSubmit={handleRegister} className="space-y-3.5">
              <div ref={dropdownRef} className="relative">
                <div className="flex items-center justify-between mb-1">
                  <span className="block text-xs font-bold text-[#0B1324]">Nama Mahasiswa</span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-bold text-[#0369A1] tabular-nums">
                      {availableStudents.length} tersedia
                    </span>
                    <button
                      type="button"
                      onClick={loadMahasiswa}
                      disabled={loadingList}
                      aria-label="Muat ulang daftar mahasiswa"
                      className="p-0.5 rounded hover:bg-[#E8F0F8] text-[#0369A1] cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${loadingList ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  aria-expanded={dropdownOpen}
                  aria-haspopup="listbox"
                  onClick={() => setDropdownOpen((prev) => !prev)}
                  className="w-full px-3.5 py-2.5 bg-[#F3F7FC] hover:bg-white border border-[#B8CCE0] rounded-xl text-left flex items-center justify-between gap-2 text-sm cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <BadgeCheck className="w-4 h-4 text-[#0EA5E9] shrink-0" />
                    <span className="truncate font-bold text-[#0B1324]">
                      {selectedStudent
                        ? selectedStudent.nama
                        : loadingList
                        ? 'Memuat...'
                        : `Pilih mahasiswa (${availableStudents.length})`}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {selectedStudent && (
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label="Hapus pilihan mahasiswa"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedStudent(null);
                          setRegNim('');
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            setSelectedStudent(null);
                            setRegNim('');
                          }
                        }}
                        className="p-0.5 rounded hover:bg-[#E8F0F8] text-[#64748B]"
                      >
                        <X className="w-3.5 h-3.5" />
                      </span>
                    )}
                    <ChevronDown
                      className={`w-4 h-4 text-[#64748B] transition-transform ${
                        dropdownOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </div>
                </button>

                {dropdownOpen && (
                  <div className="absolute z-30 mt-1.5 w-full bg-white rounded-2xl shadow-xl border border-[#B8CCE0] overflow-hidden">
                    <div className="p-2 bg-[#E8F0F8]/80 border-b border-[#D3E1F0]">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          ref={searchInputRef}
                          type="text"
                          maxLength={60}
                          value={dropdownSearch}
                          onChange={(e) => setDropdownSearch(e.target.value)}
                          placeholder="Cari nama atau NIM..."
                          aria-label="Cari nama atau NIM mahasiswa"
                          className="w-full pl-8 pr-3 py-1.5 bg-white border border-[#B8CCE0] rounded-xl text-xs text-[#0B1324] focus:outline-none focus:border-[#38BDF8]"
                        />
                      </div>
                    </div>
                    <div
                      role="listbox"
                      aria-label="Daftar mahasiswa tersedia"
                      className="max-h-52 overflow-y-auto divide-y divide-[#F1F5F9]"
                    >
                      {filteredStudents.length === 0 ? (
                        <div className="p-4 text-center text-xs text-[#64748B]">
                          Tidak ditemukan.
                        </div>
                      ) : (
                        filteredStudents.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            role="option"
                            aria-selected={String(selectedStudent?.id) === String(m.id)}
                            onClick={() => handleSelectStudent(m)}
                            className="w-full px-3.5 py-2 text-left hover:bg-[#F0F9FF] flex items-center justify-between gap-2 cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-extrabold text-[#0B1324] truncate">
                                {m.nama}
                              </p>
                              <p className="text-[11px] font-mono text-[#64748B]">
                                {m.nim || '03SIFP013'}
                              </p>
                            </div>
                            {String(selectedStudent?.id) === String(m.id) && (
                              <Check className="w-4 h-4 text-[#0EA5E9] shrink-0" />
                            )}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor={regNimFieldId}
                    className="block text-xs font-bold text-[#0B1324] mb-1"
                  >
                    NIM
                  </label>
                  <div className="relative">
                    <Hash className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id={regNimFieldId}
                      type="text"
                      readOnly
                      value={regNim}
                      className="w-full pl-9 pr-3 py-2 border border-[#D3E1F0] rounded-xl text-[#334155] font-mono font-bold text-sm bg-[#E8F0F8]/70 cursor-not-allowed"
                      placeholder="Otomatis"
                    />
                  </div>
                </div>
                <div>
                  <label
                    htmlFor={regUserFieldId}
                    className="block text-xs font-bold text-[#0B1324] mb-1"
                  >
                    Username
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id={regUserFieldId}
                      type="text"
                      autoComplete="username"
                      maxLength={25}
                      value={regUsername}
                      onChange={(e) => setRegUsername(e.target.value.replace(/\s+/g, ''))}
                      className="w-full pl-9 pr-3 py-2 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-[#0B1324] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] text-sm"
                      placeholder="username"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label
                  htmlFor={regEmailFieldId}
                  className="block text-xs font-bold text-[#0B1324] mb-1"
                >
                  Email
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={regEmailFieldId}
                    type="email"
                    autoComplete="email"
                    maxLength={100}
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    className="w-full pl-10 pr-3.5 py-2 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-[#0B1324] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] text-sm"
                    placeholder="nama@email.com"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor={regPwdFieldId}
                    className="block text-xs font-bold text-[#0B1324]"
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
                  <Lock className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={regPwdFieldId}
                    type={showRegPwd ? 'text' : 'password'}
                    autoComplete="new-password"
                    maxLength={128}
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    className="w-full pl-10 pr-10 py-2 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-[#0B1324] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] text-sm"
                    placeholder="Min. 8 karakter"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRegPwd((prev) => !prev)}
                    aria-label={showRegPwd ? 'Sembunyikan sandi' : 'Lihat sandi'}
                    className="text-[#64748B] hover:text-[#0B1324] absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    {showRegPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || !selectedStudent || !isAuthOriginTrusted}
                className="w-full flex justify-center items-center gap-2 py-2.5 px-4 text-xs font-extrabold rounded-xl bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] text-[#7DD3FC] border border-[#38BDF8]/45 transition disabled:opacity-55 cursor-pointer shadow-sm"
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
                ) : (
                  <UserPlus className="w-4 h-4 text-[#38BDF8]" />
                )}
                <span>{loading ? 'Memproses...' : 'Aktivasi Akun'}</span>
              </button>
              <p className="text-center text-xs text-[#64748B] pt-1">
                Sudah punya akun?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="text-[#0369A1] hover:text-[#0B1324] font-extrabold hover:underline cursor-pointer transition"
                >
                  Masuk
                </button>
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}