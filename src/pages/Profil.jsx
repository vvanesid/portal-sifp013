import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import SafeAvatar from '../components/SafeAvatar';
import Modal from '../components/Modal';
import ContributorBadge from '../components/ContributorBadge';
import { buildContributorMap, getContributorProgress } from '../utils/contributorUtils';
import {
  HAPTIC_PREF_STORAGE_KEY,
  PORTAL_EVENTS,
  PORTAL_IDENTITY,
  clearPortalSensitiveStorage,
  copyToClipboard,
  emitPortalEvent,
  mapSupabaseError,
  normalizeEmail,
  onPortalEvent,
  readSecureStorageJson,
  removeStorageKey,
  sanitizeAvatarUrl,
  sanitizePlainText,
  savePendingPostLoginRoute,
  triggerHaptic,
  validateStrongPassword,
  writeSecureStorageJson,
} from '../utils/portalUtils';
import {
  User,
  Mail,
  Lock,
  KeyRound,
  Send,
  CheckCircle2,
  Loader2,
  Camera,
  Trash2,
  Shield,
  AtSign,
  Eye,
  EyeOff,
  Save,
  AlertCircle,
  RefreshCcw,
  RotateCcw,
  RotateCw,
  Copy,
  Check,
  ShieldAlert,
  Crop,
  ZoomIn,
  ZoomOut,
  Move,
  BadgeCheck,
  Sparkles,
  Vibrate,
  Download,
  Award,
  Smartphone,
  Share,
  LogOut,
  WifiOff,
  ChevronRight,
} from 'lucide-react';

const ADMIN_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);
const PROFIL_CACHE_PREFIX = 'sifp013_profil_cache_v6_';
const LEGACY_PROFIL_CACHE_PREFIX = 'sifp013_profil_cache_v5_';
const ROSTER_CACHE_KEY = 'sifp013_mhs_roster_v5';
const LEGACY_ROSTER_CACHE_KEY = 'sifp013_mhs_roster_v4';
const ANGGOTA_CACHE_KEY = 'sifp013_anggota_cache_v4';
const OTP_THROTTLE_PREFIX = 'sifp013_otp_guard_v1_';
const OTP_COOLDOWN_SECONDS = 60;
const MAX_OTP_ATTEMPTS = 5;

const ALLOWED_AVATAR_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_RAW_AVATAR_BYTES = 10 * 1024 * 1024;
const MIN_RAW_IMAGE_DIM = 32;
const MAX_RAW_IMAGE_DIM = 12000;
const CROP_VIEWPORT_SIZE = 280;
const CROP_OUTPUT_SIZE = 512;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const MAX_COMPRESSED_BASE64_LEN = 2_400_000;

// 100% sesuai Dokumen 2: kolom aktual tabel public.mahasiswa (camelCase "userId")
const PROFIL_SELECT_COLUMNS =
  'id, no, nim, nama, userId, username, email, nickname, avatar_url';

const SAFE_EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const STRENGTH_SEGMENT_COLORS = [
  'bg-[#F43F5E]',
  'bg-[#F59E0B]',
  'bg-[#06B6D4]',
  'bg-[#10B981]',
];

function clearSwAndBadgeSafe() {
  if (typeof window !== 'undefined') {
    try {
      if (typeof window.__SIFP013_SW__?.clearUserCaches === 'function') {
        void window.__SIFP013_SW__.clearUserCaches();
      } else if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.controller?.postMessage({ type: 'CLEAR_USER_CACHES' });
      }
    } catch {
      // Abaikan jika SW tidak aktif
    }
  }
  if (typeof navigator !== 'undefined') {
    try {
      if (typeof navigator.clearAppBadge === 'function') {
        navigator.clearAppBadge().catch(() => {});
      }
    } catch {
      // Abaikan jika App Badging API tidak didukung
    }
  }
}

function readHapticPreference() {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(HAPTIC_PREF_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function writeHapticPreference(enabled) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(HAPTIC_PREF_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Abaikan jika localStorage dibatasi
  }
}

function readPwaBridgeState() {
  if (typeof window === 'undefined') {
    return { canInstall: false, isInstalled: false, isIosSafari: false };
  }
  const bridge = window.__SIFP013_PWA__;
  if (bridge && typeof bridge === 'object') {
    return {
      canInstall: Boolean(bridge.canInstall),
      isInstalled: Boolean(bridge.isInstalled),
      isIosSafari: Boolean(bridge.isIosSafari),
    };
  }
  const standalone =
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches) ||
    window.navigator?.standalone === true;
  return {
    canInstall: false,
    isInstalled: standalone,
    isIosSafari: false,
  };
}

function getProfilCacheKey(userId, userEmail) {
  const idPart = userId || (userEmail ? normalizeEmail(userEmail) : 'guest');
  return `${PROFIL_CACHE_PREFIX}${idPart}`;
}

function getLegacyProfilCacheKey(userId, userEmail) {
  const idPart = userId || (userEmail ? normalizeEmail(userEmail) : 'guest');
  return `${LEGACY_PROFIL_CACHE_PREFIX}${idPart}`;
}

function getOtpGuardKey(userId, userEmail) {
  const idPart = userId || (userEmail ? normalizeEmail(userEmail) : 'guest');
  return `${OTP_THROTTLE_PREFIX}${idPart}`;
}

function isTrustedUploadedAvatarUrl(rawUrl) {
  return sanitizeAvatarUrl(rawUrl);
}

function sanitizeNickname(rawNick) {
  if (!rawNick || typeof rawNick !== 'string') return '';
  return sanitizePlainText(rawNick, { maxLen: 25, preserveNewlines: false })
    .replace(/[<>]/g, '')
    .replace(/\s{2,}/g, ' ');
}

function normalizeProfilRecord(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  return {
    id: row.id ?? null,
    no: row.no ?? null,
    nim: sanitizePlainText(row.nim ?? '', { maxLen: 40, preserveNewlines: false }),
    nama: sanitizePlainText(row.nama || '', { maxLen: 140, preserveNewlines: false }),
    username: sanitizePlainText(row.username || '', { maxLen: 40, preserveNewlines: false }),
    email: normalizeEmail(row.email),
    nickname: sanitizeNickname(row.nickname || ''),
    avatar_url: sanitizeAvatarUrl(row.avatar_url || ''),
    userId:
      typeof row.userId === 'string'
        ? sanitizePlainText(row.userId, { maxLen: 64, preserveNewlines: false })
        : null,
  };
}

function readProfilCache(cacheKey, legacyKey) {
  if (legacyKey) removeStorageKey(legacyKey);
  const parsed = readSecureStorageJson(cacheKey, null);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return {
      profil: normalizeProfilRecord(parsed.profil),
      nickname: sanitizeNickname(parsed.nickname || ''),
      avatarUrl: sanitizeAvatarUrl(parsed.avatarUrl || ''),
    };
  }
  return null;
}

function writeProfilCache(cacheKey, payload) {
  writeSecureStorageJson(cacheKey, {
    profil: normalizeProfilRecord(payload?.profil),
    nickname: sanitizeNickname(payload?.nickname || ''),
    avatarUrl: sanitizeAvatarUrl(payload?.avatarUrl || ''),
  });
}

function syncRosterCache(updatedRow) {
  if (!updatedRow || updatedRow.id === undefined || updatedRow.id === null) return;
  removeStorageKey(LEGACY_ROSTER_CACHE_KEY);
  const raw = readSecureStorageJson(ROSTER_CACHE_KEY, []);
  if (!Array.isArray(raw) || raw.length === 0) return;
  const next = raw.map((item) =>
    String(item?.id) === String(updatedRow.id)
      ? {
          ...item,
          nickname: updatedRow.nickname ?? item.nickname,
          hasAccount: true,
        }
      : item
  );
  writeSecureStorageJson(ROSTER_CACHE_KEY, next);
}

function readOtpGuard(guardKey) {
  if (typeof sessionStorage === 'undefined') {
    return { attempts: 0, cooldownUntil: 0 };
  }
  try {
    const rawStr = sessionStorage.getItem(guardKey);
    if (!rawStr) return { attempts: 0, cooldownUntil: 0 };
    const parsed = JSON.parse(rawStr, (key, value) =>
      FORBIDDEN_JSON_KEYS.has(key) ? undefined : value
    );
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        attempts: Number(parsed.attempts) || 0,
        cooldownUntil: Number(parsed.cooldownUntil) || 0,
      };
    }
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
  return { attempts: 0, cooldownUntil: 0 };
}

function writeOtpGuard(guardKey, state) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(guardKey, JSON.stringify(state));
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
}

async function hasValidImageMagicBytes(file) {
  try {
    if (!file || file.size < 24) return false;
    const buffer = await file.slice(0, 12).arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 12) return false;

    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const isPng =
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a;
    const isWebp =
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50;

    return isJpeg || isPng || isWebp;
  } catch {
    return false;
  }
}

function normalizeRotationDeg(angle = 0) {
  const deg = Math.round(Number(angle) || 0);
  return ((deg % 360) + 360) % 360;
}

function getEffectiveImageDims(imgW, imgH, rotationDeg = 0) {
  const norm = normalizeRotationDeg(rotationDeg);
  if (norm === 90 || norm === 270) {
    return { effW: imgH, effH: imgW };
  }
  return { effW: imgW, effH: imgH };
}

function clampCropOffset(nextX, nextY, imgW, imgH, zoom, rotationDeg = 0) {
  if (!imgW || !imgH) return { x: 0, y: 0 };
  const { effW, effH } = getEffectiveImageDims(imgW, imgH, rotationDeg);
  const baseScale = Math.max(CROP_VIEWPORT_SIZE / effW, CROP_VIEWPORT_SIZE / effH);
  const drawW = effW * baseScale * zoom;
  const drawH = effH * baseScale * zoom;
  const maxX = Math.max(0, (drawW - CROP_VIEWPORT_SIZE) / 2);
  const maxY = Math.max(0, (drawH - CROP_VIEWPORT_SIZE) / 2);

  return {
    x: Math.max(-maxX, Math.min(maxX, nextX)),
    y: Math.max(-maxY, Math.min(maxY, nextY)),
  };
}

function drawRotatedCoverImage(ctx, imgElement, targetSize, zoom, offset, rotationDeg = 0) {
  const imgW = imgElement.naturalWidth;
  const imgH = imgElement.naturalHeight;
  if (!imgW || !imgH) return;

  const normRot = normalizeRotationDeg(rotationDeg);
  const { effW, effH } = getEffectiveImageDims(imgW, imgH, normRot);
  const baseScale = Math.max(CROP_VIEWPORT_SIZE / effW, CROP_VIEWPORT_SIZE / effH);
  const clamped = clampCropOffset(offset.x, offset.y, imgW, imgH, zoom, normRot);
  const ratio = targetSize / CROP_VIEWPORT_SIZE;
  const totalScale = baseScale * zoom * ratio;

  ctx.save();
  ctx.translate(targetSize / 2 + clamped.x * ratio, targetSize / 2 + clamped.y * ratio);
  ctx.rotate((normRot * Math.PI) / 180);
  ctx.scale(totalScale, totalScale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(imgElement, -imgW / 2, -imgH / 2, imgW, imgH);
  ctx.restore();
}

function exportCroppedAvatarDataUrl(imgElement, zoom, offset, rotationDeg = 0) {
  const imgW = imgElement.naturalWidth;
  const imgH = imgElement.naturalHeight;
  if (!imgW || !imgH) {
    throw new Error('Dimensi gambar tidak valid.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = CROP_OUTPUT_SIZE;
  canvas.height = CROP_OUTPUT_SIZE;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Gagal memproses kanvas gambar.');
  }

  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, CROP_OUTPUT_SIZE, CROP_OUTPUT_SIZE);
  drawRotatedCoverImage(ctx, imgElement, CROP_OUTPUT_SIZE, zoom, offset, rotationDeg);

  const webpQualities = [0.88, 0.78, 0.68];
  for (let i = 0; i < webpQualities.length; i += 1) {
    const dataUrl = canvas.toDataURL('image/webp', webpQualities[i]);
    if (
      dataUrl.startsWith('data:image/webp;base64,') &&
      dataUrl.length <= MAX_COMPRESSED_BASE64_LEN
    ) {
      return dataUrl;
    }
  }

  const jpegQualities = [0.88, 0.78, 0.66, 0.54];
  for (let i = 0; i < jpegQualities.length; i += 1) {
    const dataUrl = canvas.toDataURL('image/jpeg', jpegQualities[i]);
    if (
      dataUrl.startsWith('data:image/jpeg;base64,') &&
      dataUrl.length <= MAX_COMPRESSED_BASE64_LEN
    ) {
      return dataUrl;
    }
  }

  throw new Error('Ukuran hasil foto melebihi batas.');
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function getInitials(name) {
  if (!name) return 'SI';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'SI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase() || 'SI';
}

// Export Kartu Anggota PNG (bersih dari email privat, kode aktivasi, dan artefak shadow DOM)
async function exportStudentIdCardPng({
  kodeKelas,
  avatarUrl,
  previewName,
  namaAsli,
  nickname,
  nim,
  isAdmin,
  tierLabel,
  points,
}) {
  const width = 920;
  const height = 520;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, '#090E17');
  grad.addColorStop(0.55, '#0F172A');
  grad.addColorStop(1, '#1E3A8A');
  drawRoundedRect(ctx, 0, 0, width, height, 36);
  ctx.fillStyle = grad;
  ctx.fill();

  const barGrad = ctx.createLinearGradient(0, 0, width, 0);
  barGrad.addColorStop(0, '#2563EB');
  barGrad.addColorStop(0.5, '#3B82F6');
  barGrad.addColorStop(1, '#38BDF8');
  ctx.fillStyle = barGrad;
  ctx.fillRect(0, 0, width, 8);

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, 1, 1, width - 2, height - 2, 35);
  ctx.stroke();

  ctx.fillStyle = '#38BDF8';
  ctx.font = '800 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`KARTU ANGGOTA • ${kodeKelas}`, 52, 74);

  ctx.fillStyle = '#E0F2FE';
  ctx.font = '700 18px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(
    isAdmin ? `ADMIN • ${PORTAL_IDENTITY.shortLabel}` : PORTAL_IDENTITY.shortLabel,
    width - 52,
    74
  );
  ctx.textAlign = 'left';

  // Avatar lingkaran
  const cx = 158;
  const cy = 258;
  const radius = 84;
  let loadedImg = null;
  if (avatarUrl) {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = avatarUrl;
      });
      if (img.naturalWidth > 0) loadedImg = img;
    } catch {
      loadedImg = null;
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = '#162033';
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  if (loadedImg) {
    ctx.drawImage(loadedImg, cx - radius, cy - radius, radius * 2, radius * 2);
  } else {
    ctx.fillStyle = '#38BDF8';
    ctx.font = '800 54px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(getInitials(previewName), cx, cy + 2);
  }
  ctx.restore();

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = '#38BDF8';
  ctx.lineWidth = 4;
  ctx.stroke();

  const textX = 286;
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 40px system-ui, -apple-system, sans-serif';
  ctx.fillText(String(previewName || 'Mahasiswa').slice(0, 28), textX, 206);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  ctx.fillText(String(namaAsli || '').slice(0, 42), textX, 246);

  if (nickname && nickname.toLowerCase() !== String(namaAsli || '').toLowerCase()) {
    ctx.fillStyle = '#38BDF8';
    ctx.font = '700 20px system-ui, -apple-system, sans-serif';
    ctx.fillText(`@${nickname}`, textX, 284);
  }

  ctx.fillStyle = '#E0E7FF';
  ctx.font = '700 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`NIM: ${nim || '-'}`, textX, 336);

  ctx.fillStyle = '#CBD5E1';
  ctx.font = '600 18px system-ui, -apple-system, sans-serif';
  ctx.fillText(`${tierLabel || 'Anggota'} • ${points} Poin`, 52, height - 48);

  const link = document.createElement('a');
  link.download = `Kartu-${kodeKelas}-${nim || 'anggota'}.png`;
  link.href = canvas.toDataURL('image/png');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  return true;
}

const StudentIdCard = memo(function StudentIdCard({
  kodeKelas,
  avatarUrl,
  previewName,
  namaAsli,
  nickname,
  nim,
  email,
  isVerifiedIdentity,
  isAdmin,
  hasProfileChanges,
  uploadingAvatar,
  exportingCard,
  exportSuccess,
  copiedField,
  onPickAvatar,
  onExportPng,
  onCopyText,
}) {
  const cardRef = useRef(null);
  const tiltRafRef = useRef(null);

  useEffect(() => {
    return () => {
      if (tiltRafRef.current !== null) {
        window.cancelAnimationFrame(tiltRafRef.current);
      }
    };
  }, []);

  const handleCardPointerMove = useCallback((e) => {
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

    if (tiltRafRef.current !== null) return;
    tiltRafRef.current = window.requestAnimationFrame(() => {
      tiltRafRef.current = null;
      const el = cardRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = (clientX - rect.left) / rect.width;
      const py = (clientY - rect.top) / rect.height;
      const rotY = Math.max(-6, Math.min(6, (px - 0.5) * 10));
      const rotX = Math.max(-5, Math.min(5, (0.5 - py) * 9));
      el.style.transform = `rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
      el.style.setProperty('--holo-x', `${Math.round(px * 100)}%`);
      el.style.setProperty('--holo-y', `${Math.round(py * 100)}%`);
    });
  }, []);

  const handleCardPointerLeave = useCallback(() => {
    if (tiltRafRef.current !== null) {
      window.cancelAnimationFrame(tiltRafRef.current);
      tiltRafRef.current = null;
    }
    const el = cardRef.current;
    if (!el) return;
    el.style.transform = 'rotateX(0deg) rotateY(0deg)';
  }, []);

  return (
    <div className="holo-stage">
      <div
        ref={cardRef}
        onPointerMove={handleCardPointerMove}
        onPointerLeave={handleCardPointerLeave}
        className="holo-card-3d glow-rim-card-cyan rounded-2xl"
      >
        <div className="p-5 rounded-2xl hero-pattern text-white relative overflow-hidden">
          <div aria-hidden="true" className="holo-foil-layer" />

          <div className="relative z-10 flex items-center justify-between gap-2 pb-3 mb-3.5 border-b border-[#24324B]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-lg bg-gradient-to-br from-[#38BDF8] to-[#2563EB] p-[1px] shrink-0">
                <span className="w-full h-full rounded-[7px] bg-[#0F172A] flex items-center justify-center text-[9px] font-black text-[#38BDF8]">
                  SI
                </span>
              </span>
              <span className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-[#93C5FD] truncate">
                Kartu Anggota · {kodeKelas}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span className="inline-flex items-center gap-1 text-[9.5px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#16223A] border border-[#334C78] text-[#E0F2FE]">
                <Sparkles className="w-2.5 h-2.5 text-[#38BDF8]" />
                <span>{isAdmin ? 'Admin' : 'UNPAM'}</span>
              </span>

              <button
                type="button"
                disabled={exportingCard}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onExportPng?.();
                }}
                title="Simpan Kartu PNG (tanpa email privat)"
                aria-label="Simpan Kartu Anggota sebagai gambar PNG"
                className="w-9 h-9 rounded-full bg-[#16223A] hover:bg-[#1E2E4E] border border-[#334C78] hover:border-[#38BDF8] text-[#7DD3FC] hover:text-white flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
              >
                {exportingCard ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : exportSuccess ? (
                  <Check className="w-3.5 h-3.5 text-[#34D399] btn-morph-check" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          <div className="relative z-10 holo-depth-sm flex flex-col sm:flex-row items-center gap-4">
            <div className="relative shrink-0">
              <SafeAvatar
                src={avatarUrl}
                alt={previewName}
                previewName={namaAsli}
                enablePreview
                className="w-20 h-20 rounded-full object-cover border-2 border-[#38BDF8] bg-[#0F172A]"
                fallback={
                  <div className="w-20 h-20 rounded-full bg-[#162033] text-[#38BDF8] font-extrabold text-2xl flex items-center justify-center border-2 border-[#38BDF8]">
                    {getInitials(previewName)}
                  </div>
                }
              />

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onPickAvatar?.();
                }}
                disabled={uploadingAvatar}
                aria-label="Ganti foto profil"
                title="Ganti foto"
                className="tactile-btn absolute -bottom-1 -right-1 w-10 h-10 rounded-full bg-[#38BDF8] text-[#090E17] hover:bg-[#7DD3FC] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-60"
              >
                {uploadingAvatar ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Camera className="w-4 h-4" />
                )}
              </button>
            </div>

            <div className="text-center sm:text-left min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                <h3 className="font-extrabold text-lg truncate text-white">{previewName}</h3>
                {isVerifiedIdentity && (
                  <span className="inline-flex items-center gap-1 text-[10px] bg-[#0B2A24] text-[#34D399] border border-[#145343] px-2 py-0.5 rounded-full font-extrabold">
                    <BadgeCheck className="w-3 h-3 text-[#34D399]" />
                    <span>Terverifikasi</span>
                  </span>
                )}
                {nickname.trim() && (
                  <span className="text-[11px] bg-[#0C2538] text-[#38BDF8] border border-[#154C73] px-2 py-0.5 rounded-full font-bold">
                    @{nickname.trim()}
                  </span>
                )}
                {hasProfileChanges && (
                  <span className="text-[10px] bg-[#FBBF24] text-[#090E17] px-2 py-0.5 rounded-full font-extrabold">
                    Draft
                  </span>
                )}
              </div>

              <p className="text-xs text-[#94A3B8] mt-0.5 truncate">{namaAsli}</p>

              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 mt-2.5 text-[11px]">
                {nim && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCopyText('nim', String(nim));
                    }}
                    aria-label="Salin NIM"
                    className="min-h-[36px] bg-[#1B1F44] hover:bg-[#252B5C] border border-[#373E85] px-2.5 py-1 rounded-lg font-mono text-[#E0E7FF] inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer tabular-nums"
                  >
                    <span>{nim}</span>
                    {copiedField === 'nim' ? (
                      <Check className="w-3 h-3 text-[#34D399]" />
                    ) : (
                      <Copy className="w-3 h-3 text-[#A5B4FC]" />
                    )}
                  </button>
                )}
                {email && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCopyText('email', email);
                    }}
                    aria-label="Salin email"
                    className="min-h-[36px] bg-[#16223A] hover:bg-[#1E2E4E] border border-[#24324B] px-2.5 py-1 rounded-lg text-[#CBD5E1] truncate max-w-[230px] inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer"
                  >
                    <span className="truncate">{email}</span>
                    {copiedField === 'email' ? (
                      <Check className="w-3 h-3 text-[#34D399] shrink-0" />
                    ) : (
                      <Copy className="w-3 h-3 text-[#94A3B8] shrink-0" />
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});

function AvatarCropModal({
  isOpen,
  imageUrl,
  uploadStage,
  isSubmitting,
  isOnline,
  onClose,
  onConfirmCrop,
  onError,
}) {
  const zoomSliderId = useId();
  const canvasRef = useRef(null);
  const imageRef = useRef(null);
  const renderRafRef = useRef(null);
  const dragRef = useRef({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
  });
  const pinchRef = useRef({
    active: false,
    startDist: 0,
    startZoom: MIN_ZOOM,
  });

  const [imgReady, setImgReady] = useState(false);
  const [imgDims, setImgDims] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!isOpen || !imageUrl) return undefined;

    let cancelled = false;
    const img = new Image();

    img.onload = () => {
      if (cancelled) return;
      const w = img.naturalWidth;
      const h = img.naturalHeight;

      if (
        !w ||
        !h ||
        w < MIN_RAW_IMAGE_DIM ||
        h < MIN_RAW_IMAGE_DIM ||
        w > MAX_RAW_IMAGE_DIM ||
        h > MAX_RAW_IMAGE_DIM
      ) {
        onError?.(`Resolusi harus ${MIN_RAW_IMAGE_DIM}–${MAX_RAW_IMAGE_DIM} px.`);
        onClose?.();
        return;
      }

      imageRef.current = img;
      setImgDims({ width: w, height: h });
      setZoom(MIN_ZOOM);
      setRotation(0);
      setOffset({ x: 0, y: 0 });
      setImgReady(true);
    };

    img.onerror = () => {
      if (cancelled) return;
      onError?.('File gambar rusak atau tidak didukung.');
      onClose?.();
    };

    img.src = imageUrl;

    return () => {
      cancelled = true;
      imageRef.current = null;
    };
  }, [isOpen, imageUrl, onClose, onError]);

  useEffect(() => {
    const img = imageRef.current;
    const canvas = canvasRef.current;
    if (!imgReady || !img || !canvas) return undefined;

    if (renderRafRef.current !== null) {
      window.cancelAnimationFrame(renderRafRef.current);
    }

    renderRafRef.current = window.requestAnimationFrame(() => {
      renderRafRef.current = null;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const size = CROP_VIEWPORT_SIZE;
      if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
        canvas.width = size * dpr;
        canvas.height = size * dpr;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, size, size);

      ctx.fillStyle = '#090E17';
      ctx.fillRect(0, 0, size, size);

      drawRotatedCoverImage(ctx, img, size, zoom, offset, rotation);

      const center = size / 2;
      const radius = size / 2 - 4;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, size, size);
      ctx.arc(center, center, radius, 0, Math.PI * 2, true);
      ctx.fillStyle = 'rgba(9, 14, 23, 0.64)';
      ctx.fill('evenodd');
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(center, center, radius, 0, Math.PI * 2);
      ctx.clip();

      ctx.strokeStyle = dragging ? 'rgba(96, 165, 250, 0.6)' : 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = 1;
      const third = size / 3;
      ctx.beginPath();
      ctx.moveTo(third, 0);
      ctx.lineTo(third, size);
      ctx.moveTo(third * 2, 0);
      ctx.lineTo(third * 2, size);
      ctx.moveTo(0, third);
      ctx.lineTo(size, third);
      ctx.moveTo(0, third * 2);
      ctx.lineTo(size, third * 2);
      ctx.stroke();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(center, center, radius, 0, Math.PI * 2);
      ctx.strokeStyle = dragging ? '#60A5FA' : '#38BDF8';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.restore();
    });

    return () => {
      if (renderRafRef.current !== null) {
        window.cancelAnimationFrame(renderRafRef.current);
        renderRafRef.current = null;
      }
    };
  }, [imgReady, zoom, rotation, offset, dragging]);

  const applyZoom = useCallback(
    (nextZoomVal) => {
      const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoomVal) || MIN_ZOOM));
      setZoom(clampedZoom);
      setOffset((prev) =>
        clampCropOffset(prev.x, prev.y, imgDims.width, imgDims.height, clampedZoom, rotation)
      );
    },
    [imgDims.width, imgDims.height, rotation]
  );

  const applyRotationDelta = useCallback(
    (deltaDeg) => {
      if (!imgReady || isSubmitting) return;
      triggerHaptic(8);
      setRotation((prevRot) => {
        const nextRot = normalizeRotationDeg(prevRot + deltaDeg);
        setOffset((prevOffset) =>
          clampCropOffset(
            prevOffset.x,
            prevOffset.y,
            imgDims.width,
            imgDims.height,
            zoom,
            nextRot
          )
        );
        return nextRot;
      });
    },
    [imgReady, isSubmitting, imgDims.width, imgDims.height, zoom]
  );

  const handleResetCrop = useCallback(() => {
    triggerHaptic(8);
    setRotation(0);
    setZoom(MIN_ZOOM);
    setOffset({ x: 0, y: 0 });
  }, []);

  const handlePointerDown = (e) => {
    if (!imgReady || isSubmitting || pinchRef.current.active) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;

    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Abaikan jika browser menolak pointer capture
    }
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: offset.x,
      originY: offset.y,
    };
    setDragging(true);
  };

  const handlePointerMove = (e) => {
    if (!dragRef.current.active || isSubmitting || pinchRef.current.active) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;

    const scaleFactor = CROP_VIEWPORT_SIZE / rect.width;
    const dx = (e.clientX - dragRef.current.startX) * scaleFactor;
    const dy = (e.clientY - dragRef.current.startY) * scaleFactor;

    const next = clampCropOffset(
      dragRef.current.originX + dx,
      dragRef.current.originY + dy,
      imgDims.width,
      imgDims.height,
      zoom,
      rotation
    );
    setOffset(next);
  };

  const handlePointerEnd = (e) => {
    if (!dragRef.current.active) return;
    if (dragRef.current.pointerId !== null) {
      try {
        e.currentTarget.releasePointerCapture?.(dragRef.current.pointerId);
      } catch {
        // Abaikan jika pointer capture sudah dilepas
      }
    }
    dragRef.current.active = false;
    dragRef.current.pointerId = null;
    setDragging(false);
  };

  // Dukungan Pinch-to-Zoom 2 jari khusus layar sentuh mobile
  const handleCanvasTouchStart = (e) => {
    if (!imgReady || isSubmitting) return;
    if (e.touches.length === 2) {
      dragRef.current.active = false;
      setDragging(false);
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchRef.current = {
        active: true,
        startDist: Math.max(10, Math.hypot(dx, dy)),
        startZoom: zoom,
      };
    }
  };

  const handleCanvasTouchMove = (e) => {
    if (!pinchRef.current.active || e.touches.length !== 2 || isSubmitting) return;
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    const dist = Math.hypot(dx, dy);
    const ratio = dist / pinchRef.current.startDist;
    applyZoom(Number((pinchRef.current.startZoom * ratio).toFixed(2)));
  };

  const handleCanvasTouchEnd = (e) => {
    if (e.touches.length < 2) {
      pinchRef.current.active = false;
    }
  };

  const handleWheelZoom = (e) => {
    if (!imgReady || isSubmitting) return;
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.12 : -0.12;
    applyZoom(Number((zoom + step).toFixed(2)));
  };

  const handleConfirm = () => {
    if (!imgReady || !imageRef.current || isSubmitting || !isOnline) return;
    try {
      const dataUrl = exportCroppedAvatarDataUrl(imageRef.current, zoom, offset, rotation);
      onConfirmCrop?.(dataUrl);
    } catch (err) {
      onError?.(err?.message || 'Gagal memotong gambar.');
    }
  };

  const isAdjusted = rotation !== 0 || zoom > MIN_ZOOM || offset.x !== 0 || offset.y !== 0;

  return (
    <Modal
      isOpen={isOpen}
      onClose={isSubmitting ? undefined : onClose}
      title="Potong Foto"
      badge="1:1"
      icon={<Crop className="w-4 h-4" />}
      size="sm"
      mobileSheet
      closeOnBackdrop={!isSubmitting}
      closeOnEsc={!isSubmitting}
      hideCloseButton={isSubmitting}
      footer={
        <div className="w-full flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="btn-ghost min-h-[42px] px-4 py-2 text-xs"
          >
            Batal
          </button>
          <button
            type="button"
            data-autofocus="true"
            disabled={!imgReady || isSubmitting || !isOnline}
            onClick={handleConfirm}
            className="btn-primary tactile-btn min-h-[42px] px-4 py-2 text-xs font-extrabold"
          >
            {isSubmitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            <span>{isSubmitting ? uploadStage || 'Mengunggah...' : 'Simpan Foto'}</span>
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-col items-center">
          <div className="relative w-full max-w-[280px] aspect-square rounded-2xl overflow-hidden border border-[var(--border-strong)] bg-[#090E17]">
            {!imgReady ? (
              <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-[#38BDF8]">
                <Loader2 className="w-6 h-6 animate-spin" />
                <span className="text-xs font-bold">Memuat foto...</span>
              </div>
            ) : (
              <canvas
                ref={canvasRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerEnd}
                onPointerCancel={handlePointerEnd}
                onTouchStart={handleCanvasTouchStart}
                onTouchMove={handleCanvasTouchMove}
                onTouchEnd={handleCanvasTouchEnd}
                onTouchCancel={handleCanvasTouchEnd}
                onWheel={handleWheelZoom}
                aria-label="Area potong foto profil, geser atau cubit untuk zoom"
                className={`w-full h-full block touch-none select-none ${
                  isSubmitting
                    ? 'cursor-wait'
                    : dragging
                    ? 'cursor-grabbing'
                    : 'cursor-grab'
                }`}
              />
            )}

            {isSubmitting && (
              <div className="absolute inset-0 bg-[#090E17] flex flex-col items-center justify-center gap-2 text-white">
                <Loader2 className="w-7 h-7 animate-spin text-[#38BDF8]" />
                <span className="text-xs font-extrabold text-[#38BDF8]">
                  {uploadStage || 'Memproses...'}
                </span>
              </div>
            )}
          </div>

          <p className="mt-2 text-[11px] font-semibold text-[var(--text-muted)] inline-flex items-center gap-1.5 tabular-nums">
            <Move className="w-3 h-3 text-[var(--accent-cyan)]" />
            <span>Seret / cubit · {rotation}° · 512×512 px</span>
          </p>
        </div>

        <div className="surface-subcard p-3.5 rounded-xl space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-solid)]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={isSubmitting || !imgReady}
                onClick={() => applyRotationDelta(-90)}
                aria-label="Putar kiri 90 derajat"
                title="Putar Kiri (-90°)"
                className="btn-ghost min-h-[40px] px-3 py-1.5 text-xs"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                <span>Kiri</span>
              </button>

              <button
                type="button"
                disabled={isSubmitting || !imgReady}
                onClick={() => applyRotationDelta(90)}
                aria-label="Putar kanan 90 derajat"
                title="Putar Kanan (+90°)"
                className="btn-ghost min-h-[40px] px-3 py-1.5 text-xs"
              >
                <RotateCw className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                <span>Kanan</span>
              </button>
            </div>

            <button
              type="button"
              disabled={isSubmitting || !isAdjusted}
              onClick={handleResetCrop}
              aria-label="Reset sudut, zoom, dan posisi"
              title="Reset"
              className="btn-ghost min-h-[40px] px-3 py-1.5 text-xs shrink-0"
            >
              <RefreshCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor={zoomSliderId} className="font-extrabold text-[var(--text-primary)]">
                Zoom
              </label>
              <span className="font-mono font-bold text-[var(--accent-royal)] tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSubmitting || zoom <= MIN_ZOOM}
                onClick={() => applyZoom(Number((zoom - 0.15).toFixed(2)))}
                aria-label="Perkecil"
                className="w-10 h-10 rounded-full bg-[var(--surface-1)] hover:bg-[var(--bg-muted)] border border-[var(--border-solid)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-45 cursor-pointer shrink-0"
              >
                <ZoomOut className="w-4 h-4" />
              </button>

              <input
                id={zoomSliderId}
                type="range"
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={0.02}
                disabled={isSubmitting || !imgReady}
                value={zoom}
                onChange={(e) => applyZoom(e.target.value)}
                className="flex-1 h-2 accent-[var(--accent-royal)] cursor-pointer disabled:opacity-50"
              />

              <button
                type="button"
                disabled={isSubmitting || zoom >= MAX_ZOOM}
                onClick={() => applyZoom(Number((zoom + 0.15).toFixed(2)))}
                aria-label="Perbesar"
                className="w-10 h-10 rounded-full bg-[var(--surface-1)] hover:bg-[var(--bg-muted)] border border-[var(--border-solid)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-45 cursor-pointer shrink-0"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function ProfilContent({
  userEmail = '',
  userId = null,
  isAdmin = false,
  profilMhs = null,
  showAlert,
  showConfirm,
  onProfileUpdated,
  onPasswordChanged,
  onLogout,
}) {
  const nicknameFieldId = useId();
  const lockedNamaFieldId = useId();
  const lockedNimFieldId = useId();
  const newEmailFieldId = useId();
  const newPassFieldId = useId();
  const confirmPassFieldId = useId();
  const otpFieldId = useId();

  const portalCtx = usePortalData();
  const aktifSmt = Number(portalCtx?.aktifSmt) || PORTAL_IDENTITY.activeSemester;
  const patchLocalProfile = portalCtx?.patchLocalProfile;
  const navigateToRoute = portalCtx?.navigateToRoute;
  const mahasiswaMap = portalCtx?.mahasiswaMap || {};
  const kodeKelas = PORTAL_IDENTITY.formatClassCode(aktifSmt);

  const normalizedEmail = normalizeEmail(userEmail);
  const resolvedIsAdmin = Boolean(isAdmin || (normalizedEmail && normalizedEmail === ADMIN_EMAIL));

  const cacheKey = useMemo(
    () => getProfilCacheKey(userId, normalizedEmail),
    [userId, normalizedEmail]
  );
  const legacyCacheKey = useMemo(
    () => getLegacyProfilCacheKey(userId, normalizedEmail),
    [userId, normalizedEmail]
  );
  const otpGuardKey = useMemo(
    () => getOtpGuardKey(userId, normalizedEmail),
    [userId, normalizedEmail]
  );

  const [initialSeed] = useState(() => {
    const cached = readProfilCache(cacheKey, legacyCacheKey);
    if (cached) return cached;
    const fromProp = normalizeProfilRecord(profilMhs);
    if (fromProp) {
      return {
        profil: fromProp,
        nickname: fromProp.nickname || '',
        avatarUrl: fromProp.avatar_url || '',
      };
    }
    return null;
  });

  const [initialOtpGuard] = useState(() => readOtpGuard(otpGuardKey));

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [syncingProfil, setSyncingProfil] = useState(false);
  const [pwaState, setPwaState] = useState(() => readPwaBridgeState());
  const [installingPwa, setInstallingPwa] = useState(false);

  const [activeSubTab, setActiveSubTab] = useState('profil');
  const [profil, setProfil] = useState(() => initialSeed?.profil || null);
  const [loading, setLoading] = useState(() => !initialSeed && isSupabaseConfigured);

  // Statistik kontribusi forum pribadi (non-anonim)
  const [contribStats, setContribStats] = useState({
    points: 0,
    threadsCount: 0,
    repliesCount: 0,
    solvedCount: 0,
    likesCount: 0,
  });
  const [exportingCard, setExportingCard] = useState(false);
  const [exportSuccess, setExportSuccess] = useState(false);

  // Preferensi Haptic Micro-Feedback (localStorage)
  const [hapticEnabled, setHapticEnabled] = useState(() => readHapticPreference());

  // State Tab 1: Profil & Modal Crop
  const [nickname, setNickname] = useState(() => initialSeed?.nickname || '');
  const [avatarUrl, setAvatarUrl] = useState(() => initialSeed?.avatarUrl || '');
  const [savedSnapshot, setSavedSnapshot] = useState(() => ({
    nickname: initialSeed?.nickname || '',
    avatarUrl: initialSeed?.avatarUrl || '',
  }));
  const [cropSourceUrl, setCropSourceUrl] = useState('');
  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadStage, setUploadStage] = useState('');
  const [savingProfil, setSavingProfil] = useState(false);
  const [copiedField, setCopiedField] = useState('');
  const fileInputRef = useRef(null);

  // State Tab 2: Keamanan
  const [emailBaru, setEmailBaru] = useState('');
  const [passwordBaru, setPasswordBaru] = useState('');
  const [konfirmasiPassword, setKonfirmasiPassword] = useState('');
  const [showPass, setShowPass] = useState(false);

  // State OTP
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpCooldown, setOtpCooldown] = useState(() =>
    Math.max(0, Math.ceil((initialOtpGuard.cooldownUntil - Date.now()) / 1000))
  );
  const [otpAttempts, setOtpAttempts] = useState(() => initialOtpGuard.attempts);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const otpInputRef = useRef(null);

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const copyTimerRef = useRef(null);
  const exportTimerRef = useRef(null);
  const savingProfilRef = useRef(false);
  const uploadingAvatarRef = useRef(false);
  const otpActionRef = useRef(false);
  const cropSourceUrlRef = useRef('');

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (exportTimerRef.current) window.clearTimeout(exportTimerRef.current);
      if (cropSourceUrlRef.current) {
        URL.revokeObjectURL(cropSourceUrlRef.current);
        cropSourceUrlRef.current = '';
      }
    };
  }, []);

  // Pantau status koneksi online/offline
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

  // Sinkronisasi status instalasi PWA dari bridge App.jsx (tanpa listener ganda)
  useEffect(() => {
    const handlePwaState = (e) => {
      const detail = e?.detail || readPwaBridgeState();
      setPwaState({
        canInstall: Boolean(detail?.canInstall),
        isInstalled: Boolean(detail?.isInstalled),
        isIosSafari: Boolean(detail?.isIosSafari),
      });
    };
    handlePwaState({ detail: readPwaBridgeState() });
    window.addEventListener('sifp013-pwa-state', handlePwaState);
    return () => window.removeEventListener('sifp013-pwa-state', handlePwaState);
  }, []);

  const handleInstallPwaClick = useCallback(async () => {
    if (installingPwa) return;
    triggerHaptic(10);
    setInstallingPwa(true);
    try {
      const bridge = window.__SIFP013_PWA__;
      if (pwaState.canInstall && typeof bridge?.promptInstall === 'function') {
        await bridge.promptInstall();
      } else if (pwaState.isIosSafari && typeof bridge?.openIosGuide === 'function') {
        bridge.openIosGuide();
      } else {
        window.dispatchEvent(new CustomEvent('sifp013-pwa-install'));
      }
    } finally {
      if (isMountedRef.current) setInstallingPwa(false);
    }
  }, [installingPwa, pwaState.canInstall, pwaState.isIosSafari]);

  const handleToggleHaptic = useCallback(() => {
    setHapticEnabled((prev) => {
      const next = !prev;
      writeHapticPreference(next);
      if (next) triggerHaptic(10);
      return next;
    });
  }, []);

  const handleRequestLogout = useCallback(() => {
    if (typeof onLogout !== 'function') return;
    triggerHaptic(10);
    if (typeof showConfirm === 'function') {
      showConfirm('Keluar dari akun sekarang?', () => onLogout(), {
        title: 'Keluar Akun?',
        variant: 'danger',
        confirmText: 'Keluar',
        impactNote: null,
        requireAck: false,
      });
    } else {
      onLogout();
    }
  }, [onLogout, showConfirm]);

  const closeCropModal = useCallback(() => {
    setCropModalOpen(false);
    setUploadStage('');
    if (cropSourceUrlRef.current) {
      URL.revokeObjectURL(cropSourceUrlRef.current);
      cropSourceUrlRef.current = '';
    }
    setCropSourceUrl('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const notify = useCallback(
    (msg, type = 'info') => {
      showAlert?.(msg, type);
    },
    [showAlert]
  );

  const broadcastProfileSync = useCallback(
    (nextNick, nextAvatar, updatedRow = null) => {
      const targetEmail = normalizedEmail || updatedRow?.email || '';
      const targetUid = userId || updatedRow?.userId || null;

      if (updatedRow) {
        syncRosterCache({ ...updatedRow, nickname: nextNick || '' });
        removeStorageKey(ANGGOTA_CACHE_KEY);
      }

      patchLocalProfile?.({
        email: targetEmail,
        userId: targetUid,
        nickname: nextNick || '',
        avatar_url: nextAvatar || null,
      });

      emitPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED, {
        email: targetEmail,
        userId: targetUid,
        nickname: nextNick || '',
        avatarUrl: nextAvatar || null,
      });
      emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
      onProfileUpdated?.();
    },
    [normalizedEmail, userId, patchLocalProfile, onProfileUpdated]
  );

  const fetchProfil = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;
    if (isMountedRef.current) setSyncingProfil(true);

    try {
      const { data: authData } = await supabase.auth.getUser();
      const authUser = authData?.user;
      const meta = authUser?.user_metadata || {};
      const uid = authUser?.id || userId || null;

      let mhsData = null;

      if (!resolvedIsAdmin && uid) {
        const { data: byUid, error: uidErr } = await supabase
          .from('mahasiswa')
          .select(PROFIL_SELECT_COLUMNS)
          .eq('userId', uid)
          .maybeSingle();

        if (!uidErr && byUid) {
          mhsData = byUid;
        }
      }

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const cleanProfil = normalizeProfilRecord(mhsData);
      const resolvedNick = sanitizeNickname(
        cleanProfil?.nickname || meta.nickname || meta.username || ''
      );
      const resolvedAvatar = sanitizeAvatarUrl(cleanProfil?.avatar_url || meta.avatar_url || '');

      setProfil(cleanProfil);
      setNickname(resolvedNick);
      setAvatarUrl(resolvedAvatar);
      setSavedSnapshot({ nickname: resolvedNick, avatarUrl: resolvedAvatar });

      writeProfilCache(cacheKey, {
        profil: cleanProfil,
        nickname: resolvedNick,
        avatarUrl: resolvedAvatar,
      });
    } catch {
      // Pertahankan cache terakhir saat offline
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
        setSyncingProfil(false);
      }
    }
  }, [userId, resolvedIsAdmin, cacheKey]);

  // Muat ringkasan kontribusi forum pribadi (non-anonim)
  useEffect(() => {
    if (!isSupabaseConfigured || !normalizedEmail) return undefined;
    let cancelled = false;

    Promise.allSettled([
      supabase
        .from('forum_threads')
        .select('id, author_email, author_name, konten, upvotes, solution_comment_id, is_anonymous'),
      supabase
        .from('forum_comments')
        .select('id, thread_id, author_email, author_name, konten, is_solution, agrees, is_anonymous'),
    ]).then(([tRes, cRes]) => {
      if (cancelled || !isMountedRef.current) return;
      const threads =
        tRes.status === 'fulfilled' && Array.isArray(tRes.value?.data) ? tRes.value.data : [];
      const comments =
        cRes.status === 'fulfilled' && Array.isArray(cRes.value?.data) ? cRes.value.data : [];
      const { scoreMap } = buildContributorMap(threads, comments, mahasiswaMap);
      const entry = scoreMap?.[normalizedEmail];
      if (entry) {
        setContribStats({
          points: Number(entry.points) || 0,
          threadsCount: Number(entry.threadsCount) || 0,
          repliesCount: Number(entry.repliesCount) || 0,
          solvedCount: Number(entry.solvedCount) || 0,
          likesCount: Number(entry.likesCount) || 0,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [normalizedEmail, mahasiswaMap]);

  useEffect(() => {
    fetchProfil();

    const handleStorageSync = (e) => {
      if (e.key === cacheKey) {
        const synced = readProfilCache(cacheKey, null);
        if (synced && isMountedRef.current) {
          setProfil(synced.profil);
          setNickname(synced.nickname);
          setAvatarUrl(synced.avatarUrl);
          setSavedSnapshot({ nickname: synced.nickname, avatarUrl: synced.avatarUrl });
        }
      } else if (e.key === HAPTIC_PREF_STORAGE_KEY && isMountedRef.current) {
        setHapticEnabled(readHapticPreference());
      }
    };

    const unsubAnggotaEvent = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, fetchProfil);
    window.addEventListener('storage', handleStorageSync);
    return () => {
      unsubAnggotaEvent();
      window.removeEventListener('storage', handleStorageSync);
    };
  }, [fetchProfil, cacheKey]);

  useEffect(() => {
    const syncOtpTimer = () => {
      const { cooldownUntil } = readOtpGuard(otpGuardKey);
      const rem = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setOtpCooldown(rem);
    };
    const timer = window.setInterval(syncOtpTimer, 1000);
    return () => window.clearInterval(timer);
  }, [otpGuardKey]);

  useEffect(() => {
    if (otpSent && otpInputRef.current) {
      otpInputRef.current.focus();
    }
  }, [otpSent]);

  const hasProfileChanges =
    nickname.trim() !== savedSnapshot.nickname.trim() ||
    avatarUrl.trim() !== savedSnapshot.avatarUrl.trim();

  useEffect(() => {
    if (!hasProfileChanges) return undefined;
    const handleBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasProfileChanges]);

  const handleSwitchTab = (targetTab) => {
    if (targetTab === activeSubTab) return;
    if (activeSubTab === 'profil' && hasProfileChanges) {
      notify('Simpan atau reset perubahan profil dulu.', 'warning');
      return;
    }
    triggerHaptic(8);
    setActiveSubTab(targetTab);
  };

  const handleCopyText = useCallback(async (key, text) => {
    if (!text) return;
    triggerHaptic(10);
    const ok = await copyToClipboard(text);
    if (!ok) return;

    setCopiedField(key);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopiedField('');
    }, 1800);
  }, []);

  const handleTriggerPickAvatar = useCallback(() => {
    if (!isOnline) {
      notify('Offline. Unggah foto saat koneksi aktif.', 'warning');
      return;
    }
    fileInputRef.current?.click();
  }, [isOnline, notify]);

  const handleSelectAvatar = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const resetInput = () => {
      if (fileInputRef.current) fileInputRef.current.value = '';
    };

    if (!file.size || file.size <= 0) {
      resetInput();
      notify('File kosong atau rusak.', 'error');
      return;
    }

    if (file.type && !ALLOWED_AVATAR_MIME_TYPES.has(file.type)) {
      resetInput();
      notify('Format harus JPG, PNG, atau WebP.', 'error');
      return;
    }

    if (file.size > MAX_RAW_AVATAR_BYTES) {
      resetInput();
      notify('Ukuran maksimal 10 MB.', 'error');
      return;
    }

    const validSignature = await hasValidImageMagicBytes(file);
    if (!validSignature) {
      resetInput();
      notify('File gambar harus JPG, PNG, atau WebP valid.', 'error');
      return;
    }

    if (cropSourceUrlRef.current) {
      URL.revokeObjectURL(cropSourceUrlRef.current);
    }

    const nextBlobUrl = URL.createObjectURL(file);
    cropSourceUrlRef.current = nextBlobUrl;
    setCropSourceUrl(nextBlobUrl);
    setCropModalOpen(true);
    resetInput();
  };

  const handleConfirmCroppedAvatar = useCallback(
    async (croppedDataUrl) => {
      if (uploadingAvatarRef.current || !croppedDataUrl) return;
      if (!isOnline) {
        notify('Offline. Unggah foto saat koneksi aktif.', 'warning');
        return;
      }
      if (!isSupabaseConfigured) {
        notify('Layanan belum terkonfigurasi.', 'error');
        return;
      }

      uploadingAvatarRef.current = true;
      setUploadingAvatar(true);
      setUploadStage('Mengunggah...');

      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 18000);

      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();

        if (!session?.access_token) {
          throw new Error('Sesi berakhir. Masuk ulang.');
        }

        const response = await fetch('/api/upload-avatar', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ image: croppedDataUrl }),
          signal: controller.signal,
        });

        const result = await response.json().catch(() => ({}));
        const cleanUrl = isTrustedUploadedAvatarUrl(result?.url);

        if (!response.ok || !cleanUrl) {
          const safeErr =
            typeof result?.error === 'string' && result.error.length <= 120
              ? sanitizePlainText(result.error, { maxLen: 120, preserveNewlines: false })
              : 'Gagal unggah foto.';
          throw new Error(safeErr);
        }

        if (isMountedRef.current) setUploadStage('Menyimpan...');

        const { data: updatedAuth, error: metaErr } = await supabase.auth.updateUser({
          data: { avatar_url: cleanUrl },
        });
        if (metaErr) throw new Error('Gagal menyimpan foto ke akun.');

        const uid = updatedAuth?.user?.id || session.user?.id || userId || null;
        let updatedRow = profil;

        if (!resolvedIsAdmin && uid) {
          let targetRow = profil;
          if (!targetRow?.id) {
            const { data: foundByUid } = await supabase
              .from('mahasiswa')
              .select(PROFIL_SELECT_COLUMNS)
              .eq('userId', uid)
              .maybeSingle();
            if (foundByUid) targetRow = normalizeProfilRecord(foundByUid);
          }

          if (targetRow?.id !== null && targetRow?.id !== undefined) {
            const { data: updatedRows, error: dbErr } = await supabase
              .from('mahasiswa')
              .update({ avatar_url: cleanUrl })
              .eq('id', targetRow.id)
              .eq('userId', uid)
              .select('id');

            if (dbErr || !updatedRows || updatedRows.length === 0) {
              throw new Error('Gagal menyimpan foto ke profil.');
            }
            updatedRow = {
              ...targetRow,
              avatar_url: cleanUrl,
            };
          }
        }

        if (!isMountedRef.current) return;

        setProfil(updatedRow);
        setAvatarUrl(cleanUrl);
        setSavedSnapshot((prev) => ({ ...prev, avatarUrl: cleanUrl }));

        writeProfilCache(cacheKey, {
          profil: updatedRow,
          nickname: savedSnapshot.nickname,
          avatarUrl: cleanUrl,
        });

        triggerHaptic(10);
        closeCropModal();
        broadcastProfileSync(savedSnapshot.nickname, cleanUrl, updatedRow);
        notify('Foto profil diperbarui.', 'sukses');
      } catch (err) {
        if (isMountedRef.current) {
          const msg =
            err?.name === 'AbortError'
              ? 'Unggah timeout. Coba lagi.'
              : sanitizePlainText(err?.message || 'Gagal unggah foto.', {
                  maxLen: 120,
                  preserveNewlines: false,
                }) || 'Gagal unggah foto.';
          notify(msg, 'error');
        }
      } finally {
        window.clearTimeout(timeoutId);
        uploadingAvatarRef.current = false;
        if (isMountedRef.current) {
          setUploadingAvatar(false);
          setUploadStage('');
        }
      }
    },
    [
      isOnline,
      userId,
      profil,
      resolvedIsAdmin,
      cacheKey,
      savedSnapshot.nickname,
      closeCropModal,
      broadcastProfileSync,
      notify,
    ]
  );

  const handleSaveCustomization = async (e) => {
    e.preventDefault();
    if (savingProfilRef.current || savingProfil || uploadingAvatar) return;

    if (!isOnline) {
      notify('Offline. Simpan perubahan saat koneksi aktif.', 'warning');
      return;
    }

    if (!isSupabaseConfigured) {
      notify('Layanan belum terkonfigurasi.', 'error');
      return;
    }

    const cleanNick = sanitizeNickname(nickname).trim();
    const cleanAvatar = sanitizeAvatarUrl(avatarUrl) || null;

    if (cleanNick.length > 25) {
      notify('Nickname maksimal 25 karakter.', 'error');
      return;
    }

    savingProfilRef.current = true;
    setSavingProfil(true);
    try {
      const { data: updatedAuth, error: metaErr } = await supabase.auth.updateUser({
        data: {
          nickname: cleanNick || null,
          avatar_url: cleanAvatar,
        },
      });
      if (metaErr) throw metaErr;

      const uid = updatedAuth?.user?.id || userId || null;
      let updatedRow = profil;

      if (!resolvedIsAdmin && uid && profil?.id !== null && profil?.id !== undefined) {
        const { data: updatedRows, error: dbErr } = await supabase
          .from('mahasiswa')
          .update({
            nickname: cleanNick || null,
            avatar_url: cleanAvatar,
          })
          .eq('id', profil.id)
          .eq('userId', uid)
          .select('id');

        if (dbErr || !updatedRows || updatedRows.length === 0) {
          throw dbErr || new Error('RLS');
        }

        updatedRow = {
          ...profil,
          nickname: cleanNick || '',
          avatar_url: cleanAvatar || '',
        };
      }

      if (isMountedRef.current) {
        setProfil(updatedRow);
        setSavedSnapshot({ nickname: cleanNick, avatarUrl: cleanAvatar || '' });
        writeProfilCache(cacheKey, {
          profil: updatedRow,
          nickname: cleanNick,
          avatarUrl: cleanAvatar || '',
        });
      }

      triggerHaptic(10);
      broadcastProfileSync(cleanNick, cleanAvatar, updatedRow);
      notify('Profil disimpan.', 'sukses');
    } catch (err) {
      notify(mapSupabaseError(err, 'Gagal menyimpan profil.'), 'error');
    } finally {
      savingProfilRef.current = false;
      if (isMountedRef.current) setSavingProfil(false);
    }
  };

  const passwordPolicy = useMemo(
    () =>
      validateStrongPassword(passwordBaru, {
        nim: profil?.nim || '',
        username: profil?.username || normalizedEmail.split('@')[0] || '',
      }),
    [passwordBaru, profil?.nim, profil?.username, normalizedEmail]
  );

  const triggerSendOtp = async () => {
    if (otpActionRef.current) return;
    if (!isOnline) {
      notify('Offline. Kirim OTP saat koneksi aktif.', 'warning');
      return;
    }
    if (!isSupabaseConfigured) {
      notify('Layanan belum terkonfigurasi.', 'error');
      return;
    }
    if (!profil && !resolvedIsAdmin) {
      notify('Data akun belum tertaut.', 'error');
      return;
    }

    const guard = readOtpGuard(otpGuardKey);
    if (guard.cooldownUntil > Date.now()) {
      const waitSec = Math.ceil((guard.cooldownUntil - Date.now()) / 1000);
      notify(`Tunggu ${waitSec} detik untuk kirim ulang OTP.`, 'warning');
      return;
    }

    const cleanEmail = normalizeEmail(emailBaru);
    const cleanPass = passwordBaru.trim();

    const isEmailChanged = Boolean(cleanEmail && cleanEmail !== normalizedEmail);
    const isPassChanged = Boolean(cleanPass);

    if (!isEmailChanged && !isPassChanged) {
      notify('Isi email baru atau sandi baru.', 'error');
      return;
    }

    if (isEmailChanged && !SAFE_EMAIL_RE.test(cleanEmail)) {
      notify('Format email baru salah.', 'error');
      return;
    }

    if (isPassChanged) {
      const checkPolicy = validateStrongPassword(cleanPass, {
        nim: profil?.nim || '',
        username: profil?.username || normalizedEmail.split('@')[0] || '',
      });
      if (!checkPolicy?.valid) {
        notify(
          checkPolicy?.label === 'Terlalu umum'
            ? 'Sandi terlalu umum.'
            : checkPolicy?.label === 'Hindari NIM/username'
            ? 'Sandi dilarang memuat NIM/username.'
            : 'Sandi min. 8 karakter kombinasi huruf & angka.',
          'error'
        );
        return;
      }
      if (cleanPass !== konfirmasiPassword.trim()) {
        notify('Konfirmasi sandi tidak cocok.', 'error');
        return;
      }
    }

    otpActionRef.current = true;
    setSendingOtp(true);
    try {
      const { error } = await supabase.auth.reauthenticate();
      if (!isMountedRef.current) return;

      if (error) {
        notify(mapSupabaseError(error, 'Gagal mengirim OTP.'), 'error');
        return;
      }

      const nextCooldownUntil = Date.now() + OTP_COOLDOWN_SECONDS * 1000;
      writeOtpGuard(otpGuardKey, { attempts: 0, cooldownUntil: nextCooldownUntil });

      setOtpSent(true);
      setOtpAttempts(0);
      setOtpCode('');
      setOtpCooldown(OTP_COOLDOWN_SECONDS);
      notify(`OTP 8-digit dikirim ke ${normalizedEmail}.`, 'sukses');
    } catch {
      if (isMountedRef.current) notify('Gagal mengirim OTP.', 'error');
    } finally {
      otpActionRef.current = false;
      if (isMountedRef.current) setSendingOtp(false);
    }
  };

  const handleRequestOtp = async (e) => {
    e.preventDefault();
    await triggerSendOtp();
  };

  const handleVerifyAndSaveSecurity = async (e) => {
    e.preventDefault();
    if (otpActionRef.current) return;
    if (!isOnline) {
      notify('Offline. Verifikasi OTP saat koneksi aktif.', 'warning');
      return;
    }
    if (otpAttempts >= MAX_OTP_ATTEMPTS) {
      notify('Batas OTP tercapai. Kirim ulang OTP.', 'error');
      return;
    }

    const otpClean = otpCode.replace(/\D/g, '');
    if (otpClean.length < 8) {
      notify('Isi 8 digit OTP.', 'error');
      return;
    }

    otpActionRef.current = true;
    setVerifying(true);
    try {
      const cleanEmail = normalizeEmail(emailBaru);
      const cleanPass = passwordBaru.trim();
      const isPassChanged = Boolean(cleanPass);
      const isEmailChanged = Boolean(cleanEmail && cleanEmail !== normalizedEmail);

      const updatePayload = { nonce: otpClean };
      if (isPassChanged) updatePayload.password = cleanPass;
      if (isEmailChanged) updatePayload.email = cleanEmail;

      const { data: updateData, error: updateErr } = await supabase.auth.updateUser(updatePayload);
      if (updateErr) {
        const nextAttempts = otpAttempts + 1;
        const currentGuard = readOtpGuard(otpGuardKey);
        writeOtpGuard(otpGuardKey, { ...currentGuard, attempts: nextAttempts });
        if (isMountedRef.current) setOtpAttempts(nextAttempts);

        const msg = String(updateErr.message || '').toLowerCase();
        if (
          msg.includes('nonce') ||
          msg.includes('reauthentication') ||
          msg.includes('expired') ||
          msg.includes('invalid')
        ) {
          const sisa = Math.max(0, MAX_OTP_ATTEMPTS - nextAttempts);
          throw new Error(
            sisa > 0 ? `OTP salah (sisa ${sisa}x).` : 'Batas OTP habis. Kirim ulang OTP.'
          );
        }
        throw new Error(mapSupabaseError(updateErr, 'Gagal memperbarui keamanan akun.'));
      }

      let emailNotice = '';
      if (isEmailChanged) {
        if (
          normalizeEmail(updateData?.user?.email) === cleanEmail &&
          profil?.id !== null &&
          profil?.id !== undefined &&
          userId
        ) {
          await supabase
            .from('mahasiswa')
            .update({ email: cleanEmail })
            .eq('id', profil.id)
            .eq('userId', userId);
        } else {
          emailNotice = ` Konfirmasi dikirim ke ${cleanEmail}.`;
        }
      }

      writeOtpGuard(otpGuardKey, { attempts: 0, cooldownUntil: 0 });

      if (isMountedRef.current) {
        setOtpSent(false);
        setOtpCode('');
        setOtpAttempts(0);
        setOtpCooldown(0);
        setPasswordBaru('');
        setKonfirmasiPassword('');
        setEmailBaru('');
      }

      if (isPassChanged) {
        clearPortalSensitiveStorage();
        clearSwAndBadgeSafe();

        const logoutMsg = `Sandi diperbarui. Masuk ulang.${emailNotice}`;
        if (onPasswordChanged) {
          await onPasswordChanged(logoutMsg);
        } else {
          await supabase.auth.signOut({ scope: 'global' }).catch(() => supabase.auth.signOut());
          notify(logoutMsg, 'sukses');
        }
        return;
      }

      await fetchProfil();
      emitPortalEvent(PORTAL_EVENTS.PROFILE_UPDATED);
      emitPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED);
      onProfileUpdated?.();
      notify(`Email diperbarui.${emailNotice}`, 'sukses');
    } catch (err) {
      if (isMountedRef.current) {
        notify(
          sanitizePlainText(err?.message || 'Verifikasi gagal.', {
            maxLen: 120,
            preserveNewlines: false,
          }) || 'Verifikasi gagal.',
          'error'
        );
      }
    } finally {
      otpActionRef.current = false;
      if (isMountedRef.current) setVerifying(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto">
        <div className="surface-widget rounded-2xl p-5 sm:p-6 space-y-4" aria-hidden="true">
          <div className="flex justify-between items-center gap-3">
            <div className="h-4 w-28 rounded skeleton-shimmer" />
            <div className="h-4 w-20 rounded-full skeleton-shimmer" />
          </div>
          <div className="flex justify-between items-center gap-3">
            <div className="h-10 w-36 rounded-xl skeleton-shimmer" />
            <div className="h-10 w-44 rounded-xl skeleton-shimmer" />
          </div>
          <div className="h-44 rounded-2xl skeleton-shimmer" />
          <div className="skeleton-stat-strip rounded-xl skeleton-shimmer" />
        </div>
      </div>
    );
  }

  const emailFallbackName = normalizedEmail ? normalizedEmail.split('@')[0] : 'Mahasiswa';
  const namaAsli =
    profil?.nama ||
    (resolvedIsAdmin ? `Administrator ${PORTAL_IDENTITY.classSuffix}` : emailFallbackName);
  const previewName = nickname.trim() || namaAsli;
  const isVerifiedIdentity = Boolean(resolvedIsAdmin || profil?.userId);
  const isPasswordMismatch =
    Boolean(passwordBaru) &&
    Boolean(konfirmasiPassword) &&
    passwordBaru.trim() !== konfirmasiPassword.trim();
  const isOtpLocked = otpAttempts >= MAX_OTP_ATTEMPTS;
  const progress = getContributorProgress(contribStats.points);

  const syncStatusMeta = !isOnline
    ? {
        label: 'Offline',
        dotCls: 'bg-[var(--text-muted)]',
        textCls: 'text-[var(--text-muted)]',
      }
    : syncingProfil || savingProfil || uploadingAvatar
    ? {
        label: 'Menyinkronkan...',
        dotCls: 'bg-[var(--status-warning-text)] glow-dot-amber',
        textCls: 'text-[var(--status-warning-text)]',
      }
    : {
        label: 'Tersinkron',
        dotCls: 'bg-[var(--status-success-text)] glow-dot-emerald',
        textCls: 'text-[var(--status-success-text)]',
      };

  const handleExportCardPng = async () => {
    if (exportingCard) return;
    triggerHaptic(10);
    setExportingCard(true);
    try {
      const ok = await exportStudentIdCardPng({
        kodeKelas,
        avatarUrl,
        previewName,
        namaAsli,
        nickname: nickname.trim(),
        nim: profil?.nim || '',
        isAdmin: resolvedIsAdmin,
        tierLabel: resolvedIsAdmin ? 'Moderator' : progress.tier.label,
        points: contribStats.points,
      });
      if (ok && isMountedRef.current) {
        setExportSuccess(true);
        if (exportTimerRef.current) window.clearTimeout(exportTimerRef.current);
        exportTimerRef.current = window.setTimeout(() => {
          if (isMountedRef.current) setExportSuccess(false);
        }, 1200);
        notify('Kartu ID PNG diunduh.', 'sukses');
      }
    } catch {
      notify('Gagal mengekspor Kartu ID.', 'error');
    } finally {
      if (isMountedRef.current) setExportingCard(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto space-y-5 skeleton-handoff">
      <div className="surface-widget rounded-2xl overflow-hidden">
        <div
          aria-hidden="true"
          className="h-[2.5px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8]"
        />

        <div className="p-4 sm:p-6">
          {/* Baris Breadcrumb Ringkas + Indikator Status Sinkron */}
          <div className="flex items-center justify-between gap-2 pb-3 mb-4 border-b border-[var(--border-widget)] text-[11px]">
            <nav aria-label="Breadcrumb" className="flex items-center gap-1 font-bold min-w-0">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(8);
                  navigateToRoute?.('beranda');
                }}
                className="text-[var(--text-muted)] hover:text-[var(--accent-royal)] transition-colors duration-150 cursor-pointer"
              >
                Beranda
              </button>
              <ChevronRight className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              <span className="text-[var(--text-primary)] truncate">Profil</span>
            </nav>

            <span
              role="status"
              aria-live="polite"
              className={`inline-flex items-center gap-1.5 font-bold shrink-0 ${syncStatusMeta.textCls}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${syncStatusMeta.dotCls}`} />
              <span>{syncStatusMeta.label}</span>
            </span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                <User className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] tracking-tight">
                  Profil
                </h2>
                <span className="text-[11px] font-bold text-[var(--accent-cyan)]">
                  {kodeKelas} · {PORTAL_IDENTITY.shortLabel}
                </span>
              </div>
            </div>

            <div className="segmented-control grid grid-cols-2 w-full sm:w-auto" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeSubTab === 'profil'}
                onClick={() => handleSwitchTab('profil')}
                className={`min-h-[40px] px-4 py-2 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                  activeSubTab === 'profil'
                    ? 'bg-[var(--accent-royal)] text-white glow-density-active'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <User className="w-3.5 h-3.5" />
                <span>Profil</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSubTab === 'pengaturan'}
                onClick={() => handleSwitchTab('pengaturan')}
                className={`min-h-[40px] px-4 py-2 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                  activeSubTab === 'pengaturan'
                    ? 'bg-[var(--accent-royal)] text-white glow-density-active'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Shield className="w-3.5 h-3.5" />
                <span>Keamanan</span>
              </button>
            </div>
          </div>

          {!isOnline && (
            <div className="mb-4 badge-warning px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2">
              <WifiOff className="w-4 h-4 shrink-0" />
              <span>Offline. Perubahan akun disimpan saat koneksi aktif.</span>
            </div>
          )}

          {/* TAB 1: PROFIL */}
          {activeSubTab === 'profil' && (
            <form onSubmit={handleSaveCustomization} className="space-y-5 animate-fade-in">
              <StudentIdCard
                kodeKelas={kodeKelas}
                avatarUrl={avatarUrl}
                previewName={previewName}
                namaAsli={namaAsli}
                nickname={nickname}
                nim={profil?.nim || ''}
                email={normalizedEmail}
                isVerifiedIdentity={isVerifiedIdentity}
                isAdmin={resolvedIsAdmin}
                hasProfileChanges={hasProfileChanges}
                uploadingAvatar={uploadingAvatar}
                exportingCard={exportingCard}
                exportSuccess={exportSuccess}
                copiedField={copiedField}
                onPickAvatar={handleTriggerPickAvatar}
                onExportPng={handleExportCardPng}
                onCopyText={handleCopyText}
              />

              {/* Ringkasan Kontribusi Forum Pribadi + Strip Statistik Horizontal 1 Baris (flex divide-x) */}
              <div className="surface-sub p-4 rounded-xl space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <ContributorBadge
                    points={contribStats.points}
                    email={normalizedEmail}
                    isMod={resolvedIsAdmin}
                    size="sm"
                  />
                  <span className="text-xs font-extrabold text-[var(--text-primary)] tabular-nums inline-flex items-center gap-1">
                    <Award className="w-3.5 h-3.5 text-[var(--status-warning-text)]" />
                    <span>{resolvedIsAdmin ? 'Moderator' : `${contribStats.points} Poin`}</span>
                  </span>
                </div>

                {!resolvedIsAdmin && (
                  <div className="space-y-1">
                    <div className="w-full neu-track rounded-full h-1.5">
                      <div
                        className={`bg-gradient-to-r ${progress.tier.barClass} h-1.5 rounded-full transition-all duration-300 ${
                          progress.progressPct > 0 ? 'glow-progress-tip' : ''
                        }`}
                        style={{ width: `${progress.progressPct}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[10.5px] text-[var(--text-muted)] tabular-nums">
                      <span>Level {progress.tier.level}/8</span>
                      <span>
                        {progress.nextTier
                          ? `+${progress.remainingPoints}p ke ${progress.nextTier.label}`
                          : 'Level maksimal'}
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex divide-x divide-[var(--border-widget)] rounded-xl bg-[var(--surface-1)] border border-[var(--border-widget)] py-2 text-center">
                  <div className="min-w-0 flex-1 px-1">
                    <p className="text-xs sm:text-sm font-black text-[var(--text-primary)] tabular-nums leading-tight">
                      {contribStats.threadsCount}
                    </p>
                    <p className="text-[10px] font-semibold text-[var(--text-muted)] truncate mt-0.5">
                      Diskusi
                    </p>
                  </div>
                  <div className="min-w-0 flex-1 px-1">
                    <p className="text-xs sm:text-sm font-black text-[var(--text-primary)] tabular-nums leading-tight">
                      {contribStats.repliesCount}
                    </p>
                    <p className="text-[10px] font-semibold text-[var(--text-muted)] truncate mt-0.5">
                      Balasan
                    </p>
                  </div>
                  <div className="min-w-0 flex-1 px-1">
                    <p className="text-xs sm:text-sm font-black text-[var(--text-primary)] tabular-nums leading-tight">
                      {contribStats.solvedCount}
                    </p>
                    <p className="text-[10px] font-semibold text-[var(--text-muted)] truncate mt-0.5">
                      Solusi
                    </p>
                  </div>
                  <div className="min-w-0 flex-1 px-1">
                    <p className="text-xs sm:text-sm font-black text-[var(--text-primary)] tabular-nums leading-tight">
                      {contribStats.likesCount}
                    </p>
                    <p className="text-[10px] font-semibold text-[var(--text-muted)] truncate mt-0.5">
                      Dukungan
                    </p>
                  </div>
                </div>
              </div>

              <div className="surface-sub p-4 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="text-xs font-extrabold text-[var(--text-primary)] block">
                    Foto Profil
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    JPG / PNG / WebP · Maks. 10 MB · 1:1
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleSelectAvatar}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={handleTriggerPickAvatar}
                    disabled={uploadingAvatar || !isOnline}
                    className="btn-ghost min-h-[40px] px-3.5 py-2 text-xs"
                  >
                    {uploadingAvatar ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-royal)]" />
                    ) : (
                      <Crop className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                    )}
                    <span>{uploadingAvatar ? uploadStage || 'Mengunggah...' : 'Ganti Foto'}</span>
                  </button>

                  {avatarUrl && (
                    <button
                      type="button"
                      disabled={uploadingAvatar}
                      onClick={() => setAvatarUrl('')}
                      aria-label="Hapus foto profil"
                      title="Hapus foto"
                      className="badge-danger min-h-[40px] active:scale-95 px-3 py-2 rounded-xl text-xs font-extrabold inline-flex items-center gap-1 transition-transform duration-150 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Hapus</span>
                    </button>
                  )}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor={nicknameFieldId}
                    className="text-xs font-extrabold text-[var(--text-secondary)] flex items-center gap-1.5"
                  >
                    <AtSign className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                    <span>Nickname</span>
                  </label>
                  <span className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                    {nickname.length}/25
                  </span>
                </div>
                <input
                  id={nicknameFieldId}
                  type="text"
                  enterKeyHint="done"
                  maxLength={25}
                  value={nickname}
                  onChange={(e) => setNickname(sanitizeNickname(e.target.value))}
                  placeholder="Nama panggilan"
                  className="w-full min-h-[44px] px-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                />
              </div>

              <div className="surface-sub p-4 rounded-xl space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
                    <span>Identitas Resmi</span>
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 text-[10.5px] font-extrabold px-2 py-0.5 rounded-full ${
                      isVerifiedIdentity ? 'badge-success' : 'badge-warning'
                    }`}
                  >
                    {isVerifiedIdentity && <BadgeCheck className="w-3 h-3" />}
                    <span>{isVerifiedIdentity ? 'Terverifikasi' : 'Belum Tertaut'}</span>
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={lockedNamaFieldId}
                      className="text-[11px] font-bold text-[var(--text-muted)] block mb-1"
                    >
                      Nama Resmi
                    </label>
                    <input
                      id={lockedNamaFieldId}
                      type="text"
                      readOnly
                      disabled
                      value={namaAsli}
                      className="w-full px-3 py-2 bg-[var(--bg-muted)] border border-[var(--border-solid)] rounded-xl text-xs sm:text-sm font-extrabold text-[var(--text-secondary)] cursor-not-allowed"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={lockedNimFieldId}
                      className="text-[11px] font-bold text-[var(--text-muted)] block mb-1"
                    >
                      NIM
                    </label>
                    <input
                      id={lockedNimFieldId}
                      type="text"
                      readOnly
                      disabled
                      value={profil?.nim || '-'}
                      className="w-full px-3 py-2 bg-[var(--bg-muted)] border border-[var(--border-solid)] rounded-xl text-xs sm:text-sm font-mono font-extrabold text-[var(--text-secondary)] cursor-not-allowed tabular-nums"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                {hasProfileChanges && !savingProfil && (
                  <button
                    type="button"
                    onClick={() => {
                      setNickname(savedSnapshot.nickname);
                      setAvatarUrl(savedSnapshot.avatarUrl);
                    }}
                    className="btn-ghost min-h-[44px] px-4 py-2.5 text-xs"
                  >
                    <RefreshCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                )}

                <button
                  type="submit"
                  disabled={!isOnline || savingProfil || uploadingAvatar || !hasProfileChanges}
                  className="btn-primary tactile-btn min-h-[44px] flex-1 py-2.5 px-4 text-xs font-extrabold"
                >
                  {savingProfil ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  <span>
                    {savingProfil ? 'Menyimpan...' : hasProfileChanges ? 'Simpan' : 'Tersimpan'}
                  </span>
                </button>
              </div>
            </form>
          )}

          {/* TAB 2: KEAMANAN & PREFERENSI */}
          {activeSubTab === 'pengaturan' && (
            <div className="space-y-5 animate-fade-in">
              {/* Baris Status & Instalasi Aplikasi PWA (terhubung ke state terpusat App.jsx) */}
              <div className="surface-sub p-4 rounded-xl space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-9 h-9 rounded-xl badge-royal flex items-center justify-center shrink-0">
                      <Smartphone className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <span className="text-xs font-extrabold text-[var(--text-primary)] block">
                        Aplikasi Portal
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] block truncate">
                        {pwaState.isInstalled
                          ? 'Berjalan dalam mode aplikasi'
                          : 'Buka cepat dari layar utama'}
                      </span>
                    </div>
                  </div>

                  {pwaState.isInstalled ? (
                    <span className="badge-success inline-flex items-center gap-1 text-[11px] font-extrabold px-2.5 py-1 rounded-full shrink-0">
                      <BadgeCheck className="w-3.5 h-3.5" />
                      <span>Sudah terinstal</span>
                    </span>
                  ) : pwaState.canInstall || pwaState.isIosSafari ? (
                    <button
                      type="button"
                      disabled={installingPwa}
                      onClick={handleInstallPwaClick}
                      className="btn-primary tactile-btn min-h-[40px] px-3.5 py-2 text-xs shrink-0"
                    >
                      {installingPwa ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>Install Aplikasi</span>
                    </button>
                  ) : (
                    <span className="badge-info text-[10.5px] font-bold px-2.5 py-1 rounded-full shrink-0">
                      Web App
                    </span>
                  )}
                </div>

                {!pwaState.isInstalled && !pwaState.canInstall && pwaState.isIosSafari && (
                  <div className="p-2.5 rounded-lg bg-[var(--surface-1)] border border-[var(--border-widget)] text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    <span className="font-bold text-[var(--text-primary)]">iOS Safari:</span>{' '}
                    1. Ketuk <Share className="w-3 h-3 inline -mt-0.5 text-[var(--accent-royal)]" />{' '}
                    <strong>Bagikan</strong> → 2. Pilih <strong>Tambahkan ke Layar Utama</strong>.
                  </div>
                )}
              </div>

              <div className="surface-sub p-4 rounded-xl flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-xl badge-info flex items-center justify-center shrink-0">
                    <Vibrate className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <span className="text-xs font-extrabold text-[var(--text-primary)] block">
                      Haptik
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)] block">
                      Getaran saat aksi
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={hapticEnabled}
                  aria-label="Aktifkan atau matikan umpan balik haptik"
                  onClick={handleToggleHaptic}
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] ${
                    hapticEnabled
                      ? 'bg-[var(--accent-royal)] border-[var(--accent-royal)]'
                      : 'bg-[var(--bg-muted)] border-[var(--border-strong)]'
                  }`}
                >
                  <span
                    key={hapticEnabled ? 'haptic-on' : 'haptic-off'}
                    aria-hidden="true"
                    style={{ '--toggle-x': hapticEnabled ? '1.5rem' : '0.25rem' }}
                    className="toggle-squash-thumb toggle-squash-active inline-block h-5 w-5 rounded-full bg-white shadow"
                  />
                </button>
              </div>

              <div className="surface-sub p-4 rounded-xl flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <span className="text-[11px] text-[var(--text-muted)] flex items-center gap-1 font-bold">
                    <Mail className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                    <span>Email Aktif</span>
                  </span>
                  <span className="font-extrabold text-[var(--text-primary)] block mt-0.5 truncate">
                    {normalizedEmail || '-'}
                  </span>
                </div>
                <span className="badge-success text-[11px] font-extrabold px-2.5 py-1 rounded-full shrink-0">
                  Terverifikasi
                </span>
              </div>

              <form onSubmit={handleRequestOtp} className="space-y-4">
                <div>
                  <label
                    htmlFor={newEmailFieldId}
                    className="text-xs font-extrabold text-[var(--text-secondary)] mb-1 flex items-center gap-1.5"
                  >
                    <Mail className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                    <span>Email Baru (Opsional)</span>
                  </label>
                  <input
                    id={newEmailFieldId}
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    maxLength={100}
                    value={emailBaru}
                    onChange={(e) => setEmailBaru(e.target.value)}
                    disabled={otpSent}
                    placeholder="nama@email.com"
                    className="w-full min-h-[44px] px-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] disabled:bg-[var(--bg-muted)] disabled:text-[var(--text-muted)] transition-colors duration-150"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label
                        htmlFor={newPassFieldId}
                        className="text-xs font-extrabold text-[var(--text-secondary)] flex items-center gap-1.5"
                      >
                        <Lock className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                        <span>Sandi Baru</span>
                      </label>
                      {passwordPolicy && (
                        <span className={`text-[10px] font-extrabold ${passwordPolicy.textCls}`}>
                          {passwordPolicy.label}
                        </span>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        id={newPassFieldId}
                        type={showPass ? 'text' : 'password'}
                        autoComplete="new-password"
                        maxLength={128}
                        value={passwordBaru}
                        onChange={(e) => setPasswordBaru(e.target.value)}
                        disabled={otpSent}
                        placeholder="Min. 8 karakter"
                        className="w-full min-h-[44px] pl-3.5 pr-12 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] disabled:bg-[var(--bg-muted)] disabled:text-[var(--text-muted)] transition-colors duration-150"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass((prev) => !prev)}
                        aria-label={showPass ? 'Sembunyikan sandi' : 'Lihat sandi'}
                        className="w-10 h-10 rounded-full absolute right-1 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center cursor-pointer transition-colors duration-150"
                      >
                        {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>

                    {passwordPolicy && (
                      <div className="mt-2 space-y-1.5">
                        <div
                          className="grid grid-cols-4 gap-1"
                          role="progressbar"
                          aria-valuenow={passwordPolicy.level}
                          aria-valuemin={0}
                          aria-valuemax={4}
                          aria-label="Kekuatan sandi baru"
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
                        <div className="flex flex-wrap gap-1 text-[10px]">
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold ${
                              passwordPolicy.checks.minLen
                                ? 'badge-success'
                                : 'bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)]'
                            }`}
                          >
                            8+ Karakter
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold ${
                              passwordPolicy.checks.hasLetter
                                ? 'badge-success'
                                : 'bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)]'
                            }`}
                          >
                            Huruf
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold ${
                              passwordPolicy.checks.hasNumber
                                ? 'badge-success'
                                : 'bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)]'
                            }`}
                          >
                            Angka
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold ${
                              passwordPolicy.checks.hasUpperOrSymbol
                                ? 'badge-success'
                                : 'bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-muted)]'
                            }`}
                          >
                            Kapital / Simbol
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor={confirmPassFieldId}
                      className="text-xs font-extrabold text-[var(--text-secondary)] mb-1 flex items-center gap-1.5"
                    >
                      <Lock className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>Konfirmasi Sandi</span>
                    </label>
                    <input
                      id={confirmPassFieldId}
                      type={showPass ? 'text' : 'password'}
                      autoComplete="new-password"
                      maxLength={128}
                      value={konfirmasiPassword}
                      onChange={(e) => setKonfirmasiPassword(e.target.value)}
                      disabled={otpSent}
                      placeholder="Ulangi sandi"
                      className={`w-full min-h-[44px] px-3.5 py-2.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 disabled:bg-[var(--bg-muted)] disabled:text-[var(--text-muted)] transition-colors duration-150 ${
                        isPasswordMismatch
                          ? 'border-[var(--status-danger-text)] focus:ring-[var(--status-danger-border)]'
                          : 'border-[var(--border-strong)] focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)]'
                      }`}
                    />
                  </div>
                </div>

                {isPasswordMismatch && (
                  <p className="text-[11px] font-bold text-[var(--status-danger-text)] flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>Konfirmasi sandi tidak cocok.</span>
                  </p>
                )}

                <p className="badge-warning text-[11px] font-semibold px-3 py-2 rounded-xl">
                  Akun keluar otomatis setelah sandi diubah.
                </p>

                {!otpSent && (
                  <button
                    type="submit"
                    disabled={!isOnline || sendingOtp || isPasswordMismatch}
                    className="btn-primary tactile-btn min-h-[44px] w-full py-2.5 px-4 text-xs font-extrabold"
                  >
                    {sendingOtp ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                    <span>{sendingOtp ? 'Mengirim...' : 'Kirim OTP'}</span>
                  </button>
                )}
              </form>

              {otpSent && (
                <form
                  onSubmit={handleVerifyAndSaveSecurity}
                  className="surface-sub p-4 border-[var(--accent-royal-border)] rounded-xl space-y-3 animate-fade-in"
                >
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={otpFieldId}
                      className="flex items-center gap-2 text-[var(--text-primary)] font-extrabold text-xs"
                    >
                      <KeyRound className="w-4 h-4 text-[var(--accent-royal)]" />
                      <span>OTP 8-Digit ({normalizedEmail})</span>
                    </label>

                    <button
                      type="button"
                      disabled={!isOnline || otpCooldown > 0 || sendingOtp}
                      onClick={triggerSendOtp}
                      className="min-h-[34px] text-[11px] font-extrabold text-[var(--accent-royal)] hover:underline disabled:text-[var(--text-muted)] disabled:cursor-not-allowed cursor-pointer tabular-nums"
                    >
                      {sendingOtp
                        ? 'Mengirim...'
                        : otpCooldown > 0
                        ? `Ulang (${otpCooldown}d)`
                        : 'Kirim Ulang'}
                    </button>
                  </div>

                  {isOtpLocked && (
                    <div
                      role="alert"
                      className="p-2.5 rounded-lg badge-danger text-xs font-bold flex items-center gap-1.5"
                    >
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                      <span>OTP terkunci. Minta kode baru.</span>
                    </div>
                  )}

                  <input
                    ref={otpInputRef}
                    id={otpFieldId}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    enterKeyHint="done"
                    maxLength={8}
                    disabled={isOtpLocked || verifying}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    placeholder="12345678"
                    className="w-full min-h-[48px] px-4 py-2.5 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-center font-mono text-lg tracking-widest font-extrabold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] disabled:bg-[var(--bg-muted)] transition-colors duration-150 tabular-nums"
                  />

                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={!isOnline || verifying || isOtpLocked || otpCode.trim().length < 8}
                      className="btn-success tactile-btn min-h-[44px] flex-1 py-2.5 px-4 text-xs font-extrabold"
                    >
                      {verifying ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" />
                      )}
                      <span>{verifying ? 'Memverifikasi...' : 'Verifikasi'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOtpSent(false);
                        setOtpCode('');
                        setOtpAttempts(0);
                        setOtpCooldown(0);
                        writeOtpGuard(otpGuardKey, { attempts: 0, cooldownUntil: 0 });
                      }}
                      className="btn-ghost min-h-[44px] px-4 py-2.5 text-xs"
                    >
                      Batal
                    </button>
                  </div>
                </form>
              )}

              {/* Tombol Keluar Akun (Ergonomis untuk Mobile & PWA) */}
              {typeof onLogout === 'function' && (
                <div className="pt-3 border-t border-[var(--border-widget)]">
                  <button
                    type="button"
                    onClick={handleRequestLogout}
                    className="btn-danger min-h-[44px] w-full py-2.5 px-4 text-xs font-extrabold"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Keluar Akun</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Modal Crop & Rotasi Foto Profil (HTML5 Canvas 1:1 -> ImgBB, Bottom Sheet Mobile + Pinch Zoom) */}
      <AvatarCropModal
        key={cropSourceUrl || 'closed'}
        isOpen={cropModalOpen}
        imageUrl={cropSourceUrl}
        uploadStage={uploadStage}
        isSubmitting={uploadingAvatar}
        isOnline={isOnline}
        onClose={closeCropModal}
        onConfirmCrop={handleConfirmCroppedAvatar}
        onError={(msg) => notify(msg, 'error')}
      />
    </div>
  );
}

/**
 * Gerbang Proteksi Sesi (Zero Data Leak Guard):
 * Mencegah mounting ProfilContent maupun eksekusi kueri Supabase sebelum sesi terverifikasi valid.
 */
export default function Profil(props) {
  const { userId, userEmail, showAlert } = props;
  const portalCtx = usePortalData();
  const navigateToRoute = portalCtx?.navigateToRoute;

  const cleanUid = typeof userId === 'string' ? userId.trim() : '';
  const cleanEmail = normalizeEmail(userEmail || '');
  const hasIdentity = Boolean(cleanUid || cleanEmail);
  const accountKey = `${cleanUid}:${cleanEmail}`;

  const [sessionGuard, setSessionGuard] = useState({
    key: '',
    status: 'pending',
  });

  useEffect(() => {
    if (!isSupabaseConfigured || !hasIdentity) return undefined;

    let cancelled = false;

    supabase.auth
      .getUser()
      .then(({ data, error }) => {
        if (cancelled) return;
        const verifiedUser = data?.user;
        const verifiedUid = verifiedUser?.id || '';
        const verifiedEmail = normalizeEmail(verifiedUser?.email || '');
        const matchesIdentity =
          Boolean(verifiedUser) &&
          ((cleanUid && verifiedUid === cleanUid) ||
            (cleanEmail && verifiedEmail === cleanEmail));

        if (!error && matchesIdentity) {
          setSessionGuard({ key: accountKey, status: 'authorized' });
        } else {
          setSessionGuard({ key: accountKey, status: 'denied' });
          savePendingPostLoginRoute('profil');
          showAlert?.('Sesi berakhir. Masuk ulang untuk membuka profil.', 'warning');
          navigateToRoute?.('login', { replace: true, silent: true });
        }
      })
      .catch(() => {
        if (cancelled) return;
        setSessionGuard({ key: accountKey, status: 'denied' });
        savePendingPostLoginRoute('profil');
        showAlert?.('Gagal memverifikasi sesi.', 'error');
        navigateToRoute?.('login', { replace: true, silent: true });
      });

    return () => {
      cancelled = true;
    };
  }, [hasIdentity, accountKey, cleanUid, cleanEmail, navigateToRoute, showAlert]);

  if (!hasIdentity) {
    return null;
  }

  if (isSupabaseConfigured) {
    if (sessionGuard.key !== accountKey || sessionGuard.status === 'pending') {
      return (
        <div className="max-w-2xl mx-auto">
          <div className="surface-widget rounded-2xl p-6 flex items-center justify-center gap-3 text-sm font-bold text-[var(--text-primary)] animate-fade-in">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-royal)]" />
            <span>Memverifikasi sesi...</span>
          </div>
        </div>
      );
    }

    if (sessionGuard.status !== 'authorized') {
      return null;
    }
  }

  return <ProfilContent key={accountKey} {...props} />;
}