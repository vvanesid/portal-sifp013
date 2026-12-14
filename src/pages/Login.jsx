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
  ArrowRight,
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
  Sparkles,
  User,
  UserPlus,
  X,
} from 'lucide-react';

const ADMIN_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);
const ROSTER_CACHE_KEY = 'sifp013_mhs_roster_v5';
const LEGACY_ROSTER_CACHE_KEY = 'sifp013_mhs_roster_v4';
const ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v4';
const REMEMBER_USER_KEY = 'sifp013_remembered_user_v1';
const AUTH_THROTTLE_KEY = 'sifp013_login_throttle_v2';

const MAX_LOGIN_ATTEMPTS = 5;
const BASE_LOCK_SECONDS = 30;
const RESET_COOLDOWN_SECONDS = 60;

// Tanpa karakter '%' untuk mencegah wildcard pada filter ilike PostgREST
const SAFE_EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const SAFE_USERNAME_RE = /^[a-z0-9_.-]{3,25}$/;
const SAFE_IDENTIFIER_RE = /^[a-z0-9_.-]{2,30}$/;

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
    .trim();
}

function sanitizeIdentifier(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9@._+-]/g, '');
}

function isInternalMember(row) {
  if (!row || typeof row !== 'object') return false;
  const nimStr = String(row.nim || '').trim().toUpperCase();
  if (nimStr.startsWith('EXT-')) return false;
  return Boolean(String(row.nama || '').trim());
}

function hasRegisteredAccount(row) {
  if (!row || typeof row !== 'object') return false;
  if (typeof row.hasAccount === 'boolean') return row.hasAccount;
  return Boolean(String(row.userId || '').trim());
}

function normalizeRosterItem(item) {
  if (!item || typeof item !== 'object' || item.id === undefined || item.id === null) {
    return null;
  }
  const nama = sanitizePlainText(item.nama || '', { maxLen: 140 });
  if (!nama) return null;
  return {
    id: item.id,
    nama,
    nim: sanitizePlainText(item.nim || '', { maxLen: 40 }),
    nickname: sanitizePlainText(item.nickname || '', { maxLen: 40 }),
    username: sanitizePlainText(item.username || '', { maxLen: 40 }),
    hasAccount: hasRegisteredAccount(item),
  };
}

// UU PDP: Minimalisasi & enkripsi cache roster publik di localStorage (tanpa email)
function readCachedRoster() {
  removeStorageKey(LEGACY_ROSTER_CACHE_KEY);
  const parsed = readSecureStorageJson(ROSTER_CACHE_KEY, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.map(normalizeRosterItem).filter(Boolean);
}

function writeCachedRoster(list) {
  const minimized = (Array.isArray(list) ? list : [])
    .map(normalizeRosterItem)
    .filter(Boolean);
  writeSecureStorageJson(ROSTER_CACHE_KEY, minimized);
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
  if (typeof sessionStorage === 'undefined') {
    return { fails: 0, lockCycles: 0, lockUntil: 0, resetUntil: 0 };
  }
  try {
    const raw = JSON.parse(sessionStorage.getItem(AUTH_THROTTLE_KEY) || 'null');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return {
        fails: Number(raw.fails) || 0,
        lockCycles: Number(raw.lockCycles) || 0,
        lockUntil: Number(raw.lockUntil) || 0,
        resetUntil: Number(raw.resetUntil) || 0,
      };
    }
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
  return { fails: 0, lockCycles: 0, lockUntil: 0, resetUntil: 0 };
}

function writeThrottle(next) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(AUTH_THROTTLE_KEY, JSON.stringify(next));
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
}

function suggestUsernameFromName(nama, existingSet) {
  const words = normalizeText(nama)
    .split(' ')
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);

  const first = (words[0] || '').slice(0, 16);
  if (!first || first.length < 3) return '';
  if (!existingSet.has(first)) return first;

  if (words[1]) {
    const combo = `${first}.${words[1].slice(0, 8)}`.slice(0, 22);
    if (combo.length >= 3 && !existingSet.has(combo)) return combo;
  }

  for (let i = 1; i <= 99; i += 1) {
    const candidate = `${first}${i}`;
    if (!existingSet.has(candidate)) return candidate;
  }
  return '';
}

function getInitials(nama) {
  const parts = String(nama || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'SI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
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
      barCls: 'bg-rose-500',
      textCls: 'text-rose-600 dark:text-rose-400',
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
      barCls: 'bg-rose-500',
      textCls: 'text-rose-600 dark:text-rose-400',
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
      barCls: 'bg-rose-500',
      textCls: 'text-rose-600 dark:text-rose-400',
      checks,
    };
  }
  if (score <= 2) {
    return {
      valid: true,
      label: 'Sedang',
      widthCls: 'w-2/3',
      barCls: 'bg-amber-500',
      textCls: 'text-amber-600 dark:text-amber-400',
      checks,
    };
  }
  return {
    valid: true,
    label: 'Kuat',
    widthCls: 'w-full',
    barCls: 'bg-emerald-500',
    textCls: 'text-emerald-600 dark:text-emerald-400',
    checks,
  };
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
  const regUserFieldId = useId();
  const regNimFieldId = useId();
  const regEmailFieldId = useId();
  const regPwdFieldId = useId();
  const regConfirmFieldId = useId();

  const isInitialRegister =
    initialMode === 'register' || initialMode === 'register-eksternal';

  const [mode, setMode] = useState(isInitialRegister ? 'register' : 'login');

  const [roster, setRoster] = useState(() => readCachedRoster());
  const [availableRpcIds, setAvailableRpcIds] = useState(null);
  const [loadingRoster, setLoadingRoster] = useState(() => readCachedRoster().length === 0);
  const [syncingRoster, setSyncingRoster] = useState(false);
  const [rosterError, setRosterError] = useState('');

  // State Login & Rate Limit Persisten
  const [identifier, setIdentifier] = useState(() => readRememberedUser());
  const [rememberUser, setRememberUser] = useState(() => Boolean(readRememberedUser()));
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [loginLockSeconds, setLoginLockSeconds] = useState(0);
  const [resetCooldown, setResetCooldown] = useState(0);

  // State Dropdown Mahasiswa
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [dropdownSearch, setDropdownSearch] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  // State Register
  const [regUsername, setRegUsername] = useState('');
  const [regNim, setRegNim] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [resettingPwd, setResettingPwd] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const dropdownRef = useRef(null);
  const dropdownSearchInputRef = useRef(null);
  const submittingRef = useRef(false);
  const fetchSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // UU PDP & Dokumen 2: Muat atribut publik valid (tanpa email) + RPC get_available_students
  const fetchRoster = useCallback(async (isManual = false) => {
    if (!isSupabaseConfigured) {
      if (isMountedRef.current) {
        setLoadingRoster(false);
        setSyncingRoster(false);
      }
      return;
    }

    const seq = ++fetchSeqRef.current;
    if (isManual) setSyncingRoster(true);
    setRosterError('');

    try {
      const [mhsRes, rpcRes] = await Promise.all([
        supabase
          .from('mahasiswa')
          .select('id, nama, nim, nickname, username, userId')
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
        const normalized = mhsRes.data.map(normalizeRosterItem).filter(Boolean);
        setRoster(normalized);
        writeCachedRoster(normalized);
      } else if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        const fromRpc = rpcRes.data
          .map((row) =>
            normalizeRosterItem({
              id: row.id,
              nama: row.nama,
              nim: row.nim,
              hasAccount: false,
            })
          )
          .filter(Boolean);
        setRoster(fromRpc);
        writeCachedRoster(fromRpc);
      } else {
        setRosterError('Gagal memuat roster.');
      }
    } catch {
      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;
      setRosterError('Gagal memuat roster.');
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoadingRoster(false);
        setSyncingRoster(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchRoster(false);
  }, [fetchRoster]);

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
      const { lockUntil, resetUntil } = readThrottle();
      const now = Date.now();
      setLoginLockSeconds(Math.max(0, Math.ceil((lockUntil - now) / 1000)));
      setResetCooldown(Math.max(0, Math.ceil((resetUntil - now) / 1000)));
    };
    syncTimers();
    const timer = window.setInterval(syncTimers, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
    };
  }, []);

  useEffect(() => {
    if (!dropdownOpen) return undefined;
    setHighlightedIndex(0);
    const focusTimer = window.setTimeout(() => dropdownSearchInputRef.current?.focus(), 35);
    return () => window.clearTimeout(focusTimer);
  }, [dropdownOpen]);

  const { registeredNimSet, registeredCount } = useMemo(() => {
    const nimSet = new Set();
    let count = 0;

    for (let i = 0; i < roster.length; i += 1) {
      const m = roster[i];
      if (!isInternalMember(m)) continue;

      const claimedByRpc =
        availableRpcIds instanceof Set ? !availableRpcIds.has(String(m.id)) : false;

      if (hasRegisteredAccount(m) || claimedByRpc) {
        count += 1;
        const cleanNim = normalizeNim(m.nim);
        if (cleanNim) nimSet.add(cleanNim);
      }
    }

    return {
      registeredNimSet: nimSet,
      registeredCount: count,
    };
  }, [roster, availableRpcIds]);

  const availableStudents = useMemo(() => {
    return roster
      .filter((m) => {
        if (!isInternalMember(m)) return false;
        if (hasRegisteredAccount(m)) return false;
        if (availableRpcIds instanceof Set && !availableRpcIds.has(String(m.id))) {
          return false;
        }
        const cleanNim = normalizeNim(m.nim);
        if (cleanNim && registeredNimSet.has(cleanNim)) return false;
        return true;
      })
      .sort((a, b) => (a.nama || '').localeCompare(b.nama || '', 'id'));
  }, [roster, availableRpcIds, registeredNimSet]);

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

  const takenUsernames = useMemo(() => {
    const set = new Set(['admin', 'administrator', 'sifp013', 'moderator', 'root', 'system']);
    for (let i = 0; i < roster.length; i += 1) {
      const m = roster[i];
      if (selectedStudent && String(m.id) === String(selectedStudent.id)) continue;
      if (!hasRegisteredAccount(m) && !m.username) continue;
      const nick = String(m.nickname || '').trim().toLowerCase();
      const uname = String(m.username || '').trim().toLowerCase();
      if (nick) set.add(nick);
      if (uname) set.add(uname);
    }
    return set;
  }, [roster, selectedStudent]);

  const filteredDropdownStudents = useMemo(() => {
    const q = normalizeText(dropdownSearch);
    const qDigits = normalizeNim(dropdownSearch);
    if (!q) return availableStudents;

    return availableStudents.filter((m) => {
      const nama = normalizeText(m.nama);
      const nim = normalizeNim(m.nim);
      const nick = normalizeText(m.nickname);
      return (
        nama.includes(q) ||
        (qDigits && nim.includes(qDigits)) ||
        nim.includes(q) ||
        nick.includes(q)
      );
    });
  }, [availableStudents, dropdownSearch]);

  const usernameStatus = useMemo(() => {
    const clean = regUsername.trim().toLowerCase();
    if (!clean) return null;
    if (!SAFE_USERNAME_RE.test(clean)) {
      return { ok: false, text: '3–25 karakter (a-z, 0-9, . _ -)' };
    }
    if (takenUsernames.has(clean)) {
      return { ok: false, text: `@${clean} sudah dipakai` };
    }
    return { ok: true, text: `@${clean} tersedia` };
  }, [regUsername, takenUsernames]);

  const emailStatus = useMemo(() => {
    const clean = normalizeEmail(regEmail);
    if (!clean) return null;
    if (!SAFE_EMAIL_RE.test(clean)) {
      return { ok: false, duplicate: false, text: 'Format email salah' };
    }
    if (clean === ADMIN_EMAIL) {
      return { ok: false, duplicate: true, text: 'Email sudah terdaftar' };
    }
    return { ok: true, duplicate: false, text: 'Email valid' };
  }, [regEmail]);

  const passwordPolicy = useMemo(
    () => evaluatePasswordPolicy(regPassword, { nim: regNim, username: regUsername }),
    [regPassword, regNim, regUsername]
  );

  const passwordsMatch = useMemo(() => {
    if (!regConfirmPassword) return null;
    return regPassword === regConfirmPassword;
  }, [regPassword, regConfirmPassword]);

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setErrorMsg('');
    setDropdownOpen(false);
    if (nextMode === 'register') {
      setSuccessMsg('');
      if (roster.length === 0) fetchRoster(false);
      onModeChange?.('register');
    } else {
      onModeChange?.('login');
    }
  };

  const handleSelectStudent = (student) => {
    setSelectedStudent(student);
    setRegNim(normalizeNim(student.nim) || String(student.nim || '').trim());
    setDropdownOpen(false);
    setDropdownSearch('');
    setErrorMsg('');

    const presetNick = String(student.nickname || '').trim().toLowerCase();
    if (presetNick && SAFE_USERNAME_RE.test(presetNick) && !takenUsernames.has(presetNick)) {
      setRegUsername(presetNick);
    } else if (!regUsername.trim()) {
      const autoUser = suggestUsernameFromName(student.nama, takenUsernames);
      if (autoUser) setRegUsername(autoUser);
    }
  };

  const handleClearSelectedStudent = (e) => {
    e?.stopPropagation();
    setSelectedStudent(null);
    setRegNim('');
    setErrorMsg('');
  };

  const handleDropdownKeyDown = (e) => {
    if (!dropdownOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setDropdownOpen(true);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      setDropdownOpen(false);
      return;
    }

    if (filteredDropdownStudents.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % filteredDropdownStudents.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) =>
        prev - 1 < 0 ? filteredDropdownStudents.length - 1 : prev - 1
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredDropdownStudents[highlightedIndex];
      if (target) handleSelectStudent(target);
    }
  };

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

    return `${clean}@sifp013.com`;
  };

  const handleLoginSubmit = async (e) => {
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
        if (isMountedRef.current) setErrorMsg('Format identitas tidak valid.');
        return;
      }

      const { error } = await supabase.auth.signInWithPassword({
        email: resolvedEmail,
        password,
      });

      if (error) {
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
          if (isMountedRef.current) {
            setLoginLockSeconds(lockDuration);
            setErrorMsg(`Gagal ${MAX_LOGIN_ATTEMPTS}x. Dikunci ${lockDuration} detik.`);
          }
          return;
        }

        writeThrottle({ ...throttle, fails: nextFails });
        const msg = String(error.message || '').toLowerCase();
        if (isMountedRef.current) {
          if (msg.includes('email not confirmed')) {
            setErrorMsg('Email belum diverifikasi. Cek kotak masuk.');
          } else {
            setErrorMsg('Identitas atau kata sandi salah.');
          }
        }
        return;
      }

      writeThrottle({ fails: 0, lockCycles: 0, lockUntil: 0, resetUntil: throttle.resetUntil });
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
        if (isMountedRef.current) setErrorMsg('Akun tidak ditemukan.');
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

  const handleRegisterSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading) return;
    setErrorMsg('');
    setSuccessMsg('');

    const safeEmailRedirectUrl = getSafeAuthRedirectUrl('/');
    if (!isAuthOriginTrusted || !safeEmailRedirectUrl) {
      setErrorMsg('Domain tidak resmi. Pendaftaran hanya di alamat portal resmi.');
      return;
    }

    if (!isSupabaseConfigured) {
      setErrorMsg('Layanan pendaftaran belum terkonfigurasi.');
      return;
    }

    const cleanUsername = regUsername.trim().toLowerCase();
    const cleanEmail = normalizeEmail(regEmail);

    if (!selectedStudent) {
      setErrorMsg('Pilih nama mahasiswa.');
      return;
    }

    if (!SAFE_USERNAME_RE.test(cleanUsername)) {
      setErrorMsg('Username 3–25 karakter (a-z, 0-9, . _ -).');
      return;
    }

    if (takenUsernames.has(cleanUsername)) {
      setErrorMsg(`Username @${cleanUsername} sudah dipakai.`);
      return;
    }

    if (!SAFE_EMAIL_RE.test(cleanEmail)) {
      setErrorMsg('Format email tidak valid.');
      return;
    }

    if (cleanEmail === ADMIN_EMAIL) {
      setErrorMsg('Email sudah terdaftar.');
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
      const { data: freshTarget, error: targetErr } = await supabase
        .from('mahasiswa')
        .select('id, nama, nim, nickname, username, email, userId')
        .eq('id', selectedStudent.id)
        .maybeSingle();

      if (targetErr || !freshTarget) {
        if (isMountedRef.current) {
          setErrorMsg('Data mahasiswa tidak ditemukan. Muat ulang roster.');
        }
        return;
      }

      if (hasRegisteredAccount(freshTarget)) {
        if (isMountedRef.current) {
          setSelectedStudent(null);
          setRegNim('');
          setErrorMsg('NIM sudah terdaftar. Silakan masuk.');
        }
        await fetchRoster(false);
        return;
      }

      const targetNim = normalizeNim(freshTarget.nim || selectedStudent.nim);

      const { data: duplicateRows } = await supabase
        .from('mahasiswa')
        .select('id, email, username, nickname, nim, userId')
        .or(
          `email.ilike."${cleanEmail}",username.eq."${cleanUsername}",nickname.eq."${cleanUsername}"`
        );

      if (Array.isArray(duplicateRows)) {
        const emailAlreadyUsed = duplicateRows.some(
          (m) =>
            String(m.id) !== String(freshTarget.id) &&
            normalizeEmail(m.email) === cleanEmail
        );
        if (emailAlreadyUsed) {
          if (isMountedRef.current) setErrorMsg('Email sudah digunakan.');
          return;
        }

        const usernameAlreadyUsed = duplicateRows.some((m) => {
          if (String(m.id) === String(freshTarget.id)) return false;
          const u = String(m.username || '').trim().toLowerCase();
          const n = String(m.nickname || '').trim().toLowerCase();
          return u === cleanUsername || n === cleanUsername;
        });
        if (usernameAlreadyUsed) {
          if (isMountedRef.current) setErrorMsg(`Username @${cleanUsername} sudah dipakai.`);
          return;
        }
      }

      const finalNama = freshTarget.nama;
      const finalNim = targetNim || String(freshTarget.nim || '').trim();

      const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
        email: cleanEmail,
        password: regPassword,
        options: {
          emailRedirectTo: safeEmailRedirectUrl,
          data: {
            nama: finalNama,
            nickname: cleanUsername,
            username: cleanUsername,
            nim: finalNim,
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

      const newUserId = signUpData?.user?.id || null;
      if (newUserId && freshTarget.id !== null && freshTarget.id !== undefined) {
        const { error: updateErr } = await supabase
          .from('mahasiswa')
          .update({
            userId: newUserId,
            email: cleanEmail,
            username: cleanUsername,
            nickname: cleanUsername,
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

      removeStorageKey(ANGGOTA_CACHE_KEY);
      await fetchRoster(false);
      emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
      window.dispatchEvent(new Event('sifp013-roster-updated'));

      if (signUpData?.session) {
        onLoginSuccess?.();
        return;
      }

      if (isMountedRef.current) {
        setSelectedStudent(null);
        setRegNim('');
        setRegEmail('');
        setRegUsername('');
        setIdentifier(cleanUsername);
        setPassword('');
        setRegPassword('');
        setRegConfirmPassword('');
        setSuccessMsg(`Akun @${cleanUsername} aktif. Silakan masuk.`);
        switchMode('login');
      }
    } catch {
      if (isMountedRef.current) setErrorMsg('Gagal mendaftar. Periksa koneksi internet.');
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

  const isRegisterSubmitBlocked =
    !isAuthOriginTrusted ||
    loading ||
    !selectedStudent ||
    Boolean(usernameStatus && !usernameStatus.ok) ||
    Boolean(emailStatus && !emailStatus.ok) ||
    !passwordPolicy?.valid ||
    regPassword !== regConfirmPassword;

  return (
    <div className="max-w-md mx-auto py-6 sm:py-8 animate-fade-in">
      <div className="liquid-glass-strong rounded-2xl overflow-hidden">
        {/* Garis Aksen Atas Semantik */}
        <div
          aria-hidden="true"
          className={`h-[2.5px] w-full bg-gradient-to-r ${
            mode === 'register'
              ? 'from-emerald-400 via-[#38BDF8] to-[#0EA5E9]'
              : 'from-[#38BDF8] via-[#0EA5E9] to-[#0284C7]'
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
              {mode === 'login' ? 'Masuk Portal' : 'Daftar Akun'}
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
          {/* Tab Masuk / Daftar */}
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => switchMode('login')}
              className={`py-2 px-3 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                mode === 'login'
                  ? 'bg-[#0EA5E9] text-white dark:bg-[#38BDF8] dark:text-[#060A14] shadow-2xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Masuk</span>
            </button>

            <button
              type="button"
              onClick={() => switchMode('register')}
              className={`py-2 px-3 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                mode === 'register'
                  ? 'bg-[#0EA5E9] text-white dark:bg-[#38BDF8] dark:text-[#060A14] shadow-2xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Daftar</span>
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
              className="p-3 rounded-xl badge-danger text-xs font-bold flex items-center gap-2 animate-fade-in"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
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
                    className="w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] transition-colors"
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
                    className="w-full pl-10 pr-10 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer transition-colors"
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
                    className="rounded border-[var(--border-strong)] accent-[#0EA5E9] focus:ring-[#38BDF8]"
                  />
                  <span>Ingat akun</span>
                </label>

                <button
                  type="button"
                  disabled={resettingPwd || resetCooldown > 0 || !isAuthOriginTrusted}
                  onClick={handleForgotPassword}
                  className="text-xs font-bold text-[#0284C7] dark:text-[#7DD3FC] hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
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
                Belum punya akun?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className="font-extrabold text-[#0284C7] dark:text-[#7DD3FC] hover:underline cursor-pointer"
                >
                  Daftar
                </button>
              </p>
            </form>
          ) : (
            <form onSubmit={handleRegisterSubmit} className="space-y-3.5">
              {/* Dropdown Mahasiswa */}
              <div ref={dropdownRef} className="relative">
                <div className="flex items-center justify-between mb-1">
                  <span className="block text-xs font-bold text-[var(--text-secondary)]">
                    Nama Mahasiswa
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="badge-info text-[10px] font-bold px-2 py-0.5 rounded-full tabular-nums">
                      {availableStudents.length} tersedia
                    </span>
                    <button
                      type="button"
                      onClick={() => fetchRoster(true)}
                      disabled={syncingRoster}
                      aria-label="Muat ulang daftar mahasiswa"
                      className="btn-ghost w-6 h-6 p-0"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${syncingRoster ? 'animate-spin' : ''}`}
                      />
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  aria-expanded={dropdownOpen}
                  aria-haspopup="listbox"
                  onClick={() => setDropdownOpen((prev) => !prev)}
                  onKeyDown={handleDropdownKeyDown}
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-all cursor-pointer ${
                    dropdownOpen
                      ? 'bg-[var(--bg-surface)] border-[#38BDF8] ring-2 ring-[#38BDF8]/30'
                      : 'bg-[var(--bg-subtle)] hover:bg-[var(--bg-surface)] border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <BadgeCheck className="w-4 h-4 text-[#0EA5E9] dark:text-[#38BDF8] shrink-0" />
                    {selectedStudent ? (
                      <div className="min-w-0">
                        <p className="text-sm font-extrabold text-[var(--text-primary)] truncate">
                          {selectedStudent.nama}
                        </p>
                        {selectedStudent.nim && (
                          <p className="text-[11px] font-mono font-semibold text-[#0284C7] dark:text-[#7DD3FC]">
                            {selectedStudent.nim}
                          </p>
                        )}
                      </div>
                    ) : (
                      <span className="text-sm text-[var(--text-muted)] truncate">
                        {loadingRoster
                          ? 'Memuat...'
                          : rosterError
                          ? 'Gagal memuat roster'
                          : availableStudents.length === 0
                          ? 'Semua sudah terdaftar'
                          : 'Pilih mahasiswa...'}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {selectedStudent && (
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label="Hapus pilihan mahasiswa"
                        onClick={handleClearSelectedStudent}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleClearSelectedStudent(e);
                          }
                        }}
                        className="p-1 rounded-lg hover:bg-[var(--bg-muted)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        <X className="w-3.5 h-3.5" />
                      </span>
                    )}
                    <ChevronDown
                      className={`w-4 h-4 text-[var(--text-muted)] transition-transform duration-200 ${
                        dropdownOpen ? 'rotate-180 text-[#0EA5E9]' : ''
                      }`}
                    />
                  </div>
                </button>

                {rosterError && (
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] font-bold badge-danger px-2.5 py-1.5 rounded-lg">
                    <span>{rosterError}</span>
                    <button
                      type="button"
                      onClick={() => fetchRoster(true)}
                      className="underline cursor-pointer shrink-0"
                    >
                      Coba lagi
                    </button>
                  </div>
                )}

                {dropdownOpen && (
                  <div className="liquid-glass-strong absolute z-30 mt-1.5 w-full rounded-2xl overflow-hidden animate-fade-in">
                    <div className="p-2.5 bg-[var(--bg-muted)]/60 border-b border-[var(--border-subtle)] space-y-1.5">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          ref={dropdownSearchInputRef}
                          type="text"
                          maxLength={60}
                          value={dropdownSearch}
                          onKeyDown={handleDropdownKeyDown}
                          onChange={(e) => {
                            setDropdownSearch(e.target.value);
                            setHighlightedIndex(0);
                          }}
                          placeholder="Cari nama / NIM..."
                          aria-label="Cari nama atau NIM mahasiswa"
                          className="w-full pl-8 pr-7 py-1.5 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:border-[#38BDF8]"
                        />
                        {dropdownSearch && (
                          <button
                            type="button"
                            aria-label="Hapus pencarian"
                            onClick={() => setDropdownSearch('')}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="flex items-center justify-between text-[10.5px] px-0.5 text-[var(--text-muted)] font-semibold">
                        <span>{filteredDropdownStudents.length} tersedia</span>
                        <span>{registeredCount} aktif</span>
                      </div>
                    </div>

                    <div
                      role="listbox"
                      aria-label="Daftar mahasiswa tersedia"
                      className="max-h-56 overflow-y-auto divide-y divide-[var(--border-subtle)]"
                    >
                      {filteredDropdownStudents.length === 0 ? (
                        <div className="p-4 text-center text-xs text-[var(--text-muted)]">
                          Tidak ditemukan.
                        </div>
                      ) : (
                        filteredDropdownStudents.map((m, idx) => {
                          const isSelected = String(selectedStudent?.id) === String(m.id);
                          const isHighlighted = idx === highlightedIndex;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              onMouseEnter={() => setHighlightedIndex(idx)}
                              onClick={() => handleSelectStudent(m)}
                              className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-sky-500/14'
                                  : isHighlighted
                                  ? 'bg-[var(--bg-muted)]/60'
                                  : 'hover:bg-[var(--bg-muted)]/50'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="w-7 h-7 rounded-lg bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/35 text-[10px] font-extrabold inline-flex items-center justify-center shrink-0">
                                  {getInitials(m.nama)}
                                </span>
                                <div className="min-w-0">
                                  <p className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                                    {m.nama}
                                  </p>
                                  <p className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                                    {m.nim || '03SIFP013'}
                                  </p>
                                </div>
                              </div>

                              {isSelected && (
                                <Check className="w-4 h-4 text-[#0EA5E9] dark:text-[#38BDF8] shrink-0" />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor={regUserFieldId}
                      className="block text-xs font-bold text-[var(--text-secondary)]"
                    >
                      Username
                    </label>
                    {selectedStudent && (
                      <button
                        type="button"
                        onClick={() => {
                          const suggested = suggestUsernameFromName(
                            selectedStudent.nama,
                            takenUsernames
                          );
                          if (suggested) setRegUsername(suggested);
                        }}
                        className="text-[10px] font-extrabold text-[#0284C7] dark:text-[#7DD3FC] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                      >
                        <Sparkles className="w-2.5 h-2.5" />
                        <span>Saran</span>
                      </button>
                    )}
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
                      className="w-full pl-10 pr-3 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] transition-colors"
                    />
                  </div>
                  {usernameStatus && (
                    <p
                      className={`text-[10px] font-bold mt-1 ${
                        usernameStatus.ok
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {usernameStatus.text}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor={regNimFieldId}
                    className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                  >
                    NIM
                  </label>
                  <div className="relative">
                    <Hash className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id={regNimFieldId}
                      type="text"
                      readOnly
                      value={regNim}
                      placeholder="Otomatis"
                      className="w-full pl-10 pr-3 py-2.5 border border-[var(--border-subtle)] rounded-xl text-sm bg-[var(--bg-muted)] text-[var(--text-secondary)] font-mono font-bold cursor-not-allowed"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label
                  htmlFor={regEmailFieldId}
                  className="block text-xs font-bold text-[var(--text-secondary)] mb-1"
                >
                  Email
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
                    className={`w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors ${
                      emailStatus && !emailStatus.ok
                        ? 'border-rose-400 focus:ring-rose-400/30 focus:border-rose-500'
                        : 'border-[var(--border-strong)] focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]'
                    }`}
                  />
                </div>
                {emailStatus && (
                  <div className="flex items-center justify-between gap-2 mt-1">
                    <p
                      className={`text-[10px] font-bold ${
                        emailStatus.ok
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {emailStatus.text}
                    </p>
                    {emailStatus.duplicate && (
                      <button
                        type="button"
                        onClick={() => {
                          setIdentifier(regEmail.trim());
                          switchMode('login');
                        }}
                        className="text-[10px] font-extrabold text-[#0284C7] dark:text-[#7DD3FC] hover:underline inline-flex items-center gap-0.5 cursor-pointer shrink-0"
                      >
                        <span>Masuk</span>
                        <ArrowRight className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </div>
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
                    className="w-full pl-10 pr-10 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRegPassword((prev) => !prev)}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer transition-colors"
                    aria-label={showRegPassword ? 'Sembunyikan sandi' : 'Tampilkan sandi'}
                  >
                    {showRegPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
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
                            : 'bg-[var(--bg-muted)] text-[var(--text-muted)]'
                        }`}
                      >
                        8+ Karakter
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full ${
                          passwordPolicy.checks.hasLetter
                            ? 'badge-success'
                            : 'bg-[var(--bg-muted)] text-[var(--text-muted)]'
                        }`}
                      >
                        Huruf
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full ${
                          passwordPolicy.checks.hasNumber
                            ? 'badge-success'
                            : 'bg-[var(--bg-muted)] text-[var(--text-muted)]'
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
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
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
                    className={`w-full pl-10 pr-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors ${
                      passwordsMatch === false
                        ? 'border-rose-400 focus:ring-rose-400/30 focus:border-rose-500'
                        : 'border-[var(--border-strong)] focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]'
                    }`}
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isRegisterSubmitBlocked}
                className="btn-success w-full py-2.5 px-4 text-xs font-extrabold mt-1"
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <UserPlus className="w-4 h-4" />
                )}
                <span>{loading ? 'Mendaftar...' : 'Daftar'}</span>
              </button>

              <p className="text-center text-xs text-[var(--text-muted)] pt-1">
                Sudah punya akun?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="font-extrabold text-[#0284C7] dark:text-[#7DD3FC] hover:underline cursor-pointer"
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