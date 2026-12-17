import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import SafeAvatar from '../components/SafeAvatar';
import Modal from '../components/Modal';
import {
  PORTAL_EVENTS,
  clearPortalSensitiveStorage,
  copyToClipboard,
  emitPortalEvent,
  normalizeEmail,
  onPortalEvent,
  readSecureStorageJson,
  removeStorageKey,
  sanitizeAvatarUrl,
  sanitizePlainText,
  savePendingPostLoginRoute,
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
  RotateCcw,
  Copy,
  Check,
  ShieldAlert,
  Crop,
  ZoomIn,
  ZoomOut,
  Move,
  BadgeCheck,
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

const PROFIL_SELECT_COLUMNS =
  'id, no, nim, nama, userId, username, email, nickname, avatar_url, verified_at';

const SAFE_EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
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
  const clean = sanitizeAvatarUrl(rawUrl);
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:' && host === 'i.ibb.co') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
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
    verified_at: typeof row.verified_at === 'string' ? row.verified_at : null,
    userId:
      typeof row.userId === 'string'
        ? sanitizePlainText(row.userId, { maxLen: 64, preserveNewlines: false })
        : null,
  };
}

function evaluatePasswordStrength(pass) {
  const checks = {
    minLen: pass.length >= 8,
    mixedCase: /[A-Z]/.test(pass) && /[a-z]/.test(pass),
    number: /\d/.test(pass),
    symbol: /[^A-Za-z0-9]/.test(pass),
  };

  if (!pass) {
    return {
      score: 0,
      label: '',
      color: 'bg-[var(--bg-muted)]',
      textColor: 'text-[var(--text-muted)]',
      checks,
    };
  }

  let score = 0;
  if (checks.minLen) score += 1;
  if (checks.mixedCase) score += 1;
  if (checks.number) score += 1;
  if (checks.symbol) score += 1;

  if (pass.length < 8) {
    return {
      score: 1,
      label: 'Min. 8 Karakter',
      color: 'bg-[#E11D48] dark:bg-[#FB7185]',
      textColor: 'text-[#E11D48] dark:text-[#FB7185]',
      checks,
    };
  }
  if (score <= 2) {
    return {
      score: 1,
      label: 'Lemah',
      color: 'bg-[#E11D48] dark:bg-[#FB7185]',
      textColor: 'text-[#E11D48] dark:text-[#FB7185]',
      checks,
    };
  }
  if (score === 3) {
    return {
      score: 2,
      label: 'Sedang',
      color: 'bg-[#D97706] dark:bg-[#FBBF24]',
      textColor: 'text-[#D97706] dark:text-[#FBBF24]',
      checks,
    };
  }
  return {
    score: 3,
    label: 'Kuat',
    color: 'bg-[#059669] dark:bg-[#34D399]',
    textColor: 'text-[#059669] dark:text-[#34D399]',
    checks,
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

// Verifikasi magic bytes file mencegah spoofing ekstensi berbahaya (OWASP File Upload)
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

function clampCropOffset(nextX, nextY, imgW, imgH, zoom) {
  if (!imgW || !imgH) return { x: 0, y: 0 };
  const baseScale = Math.max(CROP_VIEWPORT_SIZE / imgW, CROP_VIEWPORT_SIZE / imgH);
  const drawW = imgW * baseScale * zoom;
  const drawH = imgH * baseScale * zoom;
  const maxX = Math.max(0, (drawW - CROP_VIEWPORT_SIZE) / 2);
  const maxY = Math.max(0, (drawH - CROP_VIEWPORT_SIZE) / 2);

  return {
    x: Math.max(-maxX, Math.min(maxX, nextX)),
    y: Math.max(-maxY, Math.min(maxY, nextY)),
  };
}

// Re-encode 512x512 via HTML5 Canvas: otomatis menghapus metadata EXIF/GPS & payload berbahaya (UU PDP)
function exportCroppedAvatarDataUrl(imgElement, zoom, offset) {
  const imgW = imgElement.naturalWidth;
  const imgH = imgElement.naturalHeight;
  if (!imgW || !imgH) {
    throw new Error('Dimensi gambar tidak valid.');
  }

  const baseScale = Math.max(CROP_VIEWPORT_SIZE / imgW, CROP_VIEWPORT_SIZE / imgH);
  const drawW = imgW * baseScale * zoom;
  const drawH = imgH * baseScale * zoom;
  const clamped = clampCropOffset(offset.x, offset.y, imgW, imgH, zoom);
  const ratio = CROP_OUTPUT_SIZE / CROP_VIEWPORT_SIZE;

  const outX = ((CROP_VIEWPORT_SIZE - drawW) / 2 + clamped.x) * ratio;
  const outY = ((CROP_VIEWPORT_SIZE - drawH) / 2 + clamped.y) * ratio;
  const outW = drawW * ratio;
  const outH = drawH * ratio;

  const canvas = document.createElement('canvas');
  canvas.width = CROP_OUTPUT_SIZE;
  canvas.height = CROP_OUTPUT_SIZE;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Gagal memproses kanvas gambar.');
  }

  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, CROP_OUTPUT_SIZE, CROP_OUTPUT_SIZE);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(imgElement, outX, outY, outW, outH);

  // Prioritas WebP terkompresi (ringan & tajam), fallback ke JPEG jika browser belum mendukung enkoding WebP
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

function getInitials(name) {
  if (!name) return 'SI';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'SI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase() || 'SI';
}

function AvatarCropModal({
  isOpen,
  imageUrl,
  uploadStage,
  isSubmitting,
  onClose,
  onConfirmCrop,
  onError,
}) {
  const zoomSliderId = useId();
  const canvasRef = useRef(null);
  const miniCanvasRef = useRef(null);
  const imageRef = useRef(null);
  const dragRef = useRef({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
  });

  const [imgReady, setImgReady] = useState(false);
  const [imgDims, setImgDims] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  // Muat gambar dari Blob URL dan validasi dimensi nyata (di-reset bersih via prop key)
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

  // Render kanvas utama (1:1 + lingkaran panduan + grid 3x3) dan pratinjau lingkaran mini
  useEffect(() => {
    const img = imageRef.current;
    const canvas = canvasRef.current;
    if (!imgReady || !img || !canvas) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = CROP_VIEWPORT_SIZE;
    if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
      canvas.width = size * dpr;
      canvas.height = size * dpr;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const imgW = img.naturalWidth;
    const imgH = img.naturalHeight;
    const baseScale = Math.max(size / imgW, size / imgH);
    const drawW = imgW * baseScale * zoom;
    const drawH = imgH * baseScale * zoom;
    const clamped = clampCropOffset(offset.x, offset.y, imgW, imgH, zoom);
    const drawX = (size - drawW) / 2 + clamped.x;
    const drawY = (size - drawH) / 2 + clamped.y;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, size, size);

    ctx.fillStyle = '#090E17';
    ctx.fillRect(0, 0, size, size);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, drawX, drawY, drawW, drawH);

    // Masker gelap di luar lingkaran avatar (evenodd)
    const center = size / 2;
    const radius = size / 2 - 4;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, size, size);
    ctx.arc(center, center, radius, 0, Math.PI * 2, true);
    ctx.fillStyle = 'rgba(9, 14, 23, 0.64)';
    ctx.fill('evenodd');
    ctx.restore();

    // Grid bantu 3x3 di dalam lingkaran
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

    // Cincin panduan Cyber Cyan / Royal Blue
    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2);
    ctx.strokeStyle = dragging ? '#60A5FA' : '#38BDF8';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.restore();

    // Render pratinjau lingkaran mini (48x48)
    const mini = miniCanvasRef.current;
    if (mini) {
      const miniSize = 48;
      if (mini.width !== miniSize * dpr || mini.height !== miniSize * dpr) {
        mini.width = miniSize * dpr;
        mini.height = miniSize * dpr;
      }
      const mCtx = mini.getContext('2d');
      if (mCtx) {
        const mRatio = miniSize / size;
        mCtx.save();
        mCtx.scale(dpr, dpr);
        mCtx.clearRect(0, 0, miniSize, miniSize);
        mCtx.beginPath();
        mCtx.arc(miniSize / 2, miniSize / 2, miniSize / 2, 0, Math.PI * 2);
        mCtx.clip();
        mCtx.fillStyle = '#0F172A';
        mCtx.fillRect(0, 0, miniSize, miniSize);
        mCtx.imageSmoothingEnabled = true;
        mCtx.imageSmoothingQuality = 'high';
        mCtx.drawImage(img, drawX * mRatio, drawY * mRatio, drawW * mRatio, drawH * mRatio);
        mCtx.restore();
      }
    }
  }, [imgReady, zoom, offset, dragging]);

  const applyZoom = useCallback(
    (nextZoomVal) => {
      const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoomVal) || MIN_ZOOM));
      setZoom(clampedZoom);
      setOffset((prev) =>
        clampCropOffset(prev.x, prev.y, imgDims.width, imgDims.height, clampedZoom)
      );
    },
    [imgDims.width, imgDims.height]
  );

  const handleResetCrop = () => {
    setZoom(MIN_ZOOM);
    setOffset({ x: 0, y: 0 });
  };

  const handlePointerDown = (e) => {
    if (!imgReady || isSubmitting) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;

    e.currentTarget.setPointerCapture?.(e.pointerId);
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
    if (!dragRef.current.active || isSubmitting) return;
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
      zoom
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

  const handleWheelZoom = (e) => {
    if (!imgReady || isSubmitting) return;
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.12 : -0.12;
    applyZoom(Number((zoom + step).toFixed(2)));
  };

  const handleConfirm = () => {
    if (!imgReady || !imageRef.current || isSubmitting) return;
    try {
      const dataUrl = exportCroppedAvatarDataUrl(imageRef.current, zoom, offset);
      onConfirmCrop?.(dataUrl);
    } catch (err) {
      onError?.(err?.message || 'Gagal memotong gambar.');
    }
  };

  const isAdjusted = zoom > MIN_ZOOM || offset.x !== 0 || offset.y !== 0;

  return (
    <Modal
      isOpen={isOpen}
      onClose={isSubmitting ? undefined : onClose}
      title="Sesuaikan Foto Profil"
      subtitle="Geser & zoom untuk atur posisi."
      badge="Rasio 1:1"
      icon={<Crop className="w-4 h-4" />}
      size="sm"
      closeOnBackdrop={!isSubmitting}
      closeOnEsc={!isSubmitting}
      hideCloseButton={isSubmitting}
      footer={
        <div className="w-full flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={isSubmitting || !isAdjusted}
            onClick={handleResetCrop}
            className="btn-ghost px-3 py-2 text-xs"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="btn-ghost px-3.5 py-2 text-xs"
            >
              Batal
            </button>
            <button
              type="button"
              data-autofocus="true"
              disabled={!imgReady || isSubmitting}
              onClick={handleConfirm}
              className="btn-success px-4 py-2 text-xs font-extrabold"
            >
              {isSubmitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>{isSubmitting ? uploadStage || 'Mengunggah...' : 'Potong & Simpan'}</span>
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Area Kanvas Crop 1:1 */}
        <div className="flex flex-col items-center">
          <div className="relative w-full max-w-[280px] aspect-square rounded-2xl overflow-hidden border border-[var(--border-strong)] bg-[#090E17] shadow-md">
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
                onWheel={handleWheelZoom}
                aria-label="Area potong foto profil, geser untuk memposisikan"
                className={`w-full h-full block touch-none select-none ${
                  isSubmitting
                    ? 'cursor-wait opacity-80'
                    : dragging
                    ? 'cursor-grabbing'
                    : 'cursor-grab'
                }`}
              />
            )}

            {isSubmitting && (
              <div className="absolute inset-0 bg-[#090E17]/65 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 text-white">
                <Loader2 className="w-7 h-7 animate-spin text-[#38BDF8]" />
                <span className="text-xs font-extrabold text-[#38BDF8]">
                  {uploadStage || 'Memproses...'}
                </span>
              </div>
            )}
          </div>

          <p className="mt-2 text-[11px] font-semibold text-[var(--text-muted)] inline-flex items-center gap-1.5">
            <Move className="w-3 h-3 text-[var(--accent-cyan)]" />
            <span>Seret untuk atur posisi • Hasil 512×512 px</span>
          </p>
        </div>

        {/* Kontrol Zoom + Pratinjau Avatar Mini */}
        <div className="surface-subcard p-3.5 rounded-xl flex items-center gap-3">
          <div className="shrink-0 flex flex-col items-center gap-1">
            <canvas
              ref={miniCanvasRef}
              aria-label="Pratinjau avatar lingkaran"
              className="w-12 h-12 rounded-full border-2 border-[#38BDF8] bg-[#0F172A] shadow-2xs"
            />
            <span className="text-[9.5px] font-bold text-[var(--text-muted)]">Pratinjau</span>
          </div>

          <div className="flex-1 min-w-0 space-y-1.5">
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
                className="w-7 h-7 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-all duration-200 active:scale-95 disabled:opacity-45 cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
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
                className="flex-1 accent-[var(--accent-royal)] cursor-pointer disabled:opacity-50"
              />

              <button
                type="button"
                disabled={isSubmitting || zoom >= MAX_ZOOM}
                onClick={() => applyZoom(Number((zoom + 0.15).toFixed(2)))}
                aria-label="Perbesar"
                className="w-7 h-7 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-all duration-200 active:scale-95 disabled:opacity-45 cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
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
  onProfileUpdated,
  onPasswordChanged,
}) {
  const nicknameFieldId = useId();
  const lockedNamaFieldId = useId();
  const lockedNimFieldId = useId();
  const newEmailFieldId = useId();
  const newPassFieldId = useId();
  const confirmPassFieldId = useId();
  const otpFieldId = useId();

  const portalCtx = usePortalData();
  const aktifSmt = Number(portalCtx?.aktifSmt) || 3;
  const patchLocalProfile = portalCtx?.patchLocalProfile;
  const kodeKelas = `${String(aktifSmt).padStart(2, '0')}SIFP013`;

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

  const [activeSubTab, setActiveSubTab] = useState('profil');
  const [profil, setProfil] = useState(() => initialSeed?.profil || null);
  const [loading, setLoading] = useState(() => !initialSeed && isSupabaseConfigured);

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

  // State OTP (tersinkronisasi dengan sessionStorage)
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
  const savingProfilRef = useRef(false);
  const uploadingAvatarRef = useRef(false);
  const otpActionRef = useRef(false);
  const cropSourceUrlRef = useRef('');

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (cropSourceUrlRef.current) {
        URL.revokeObjectURL(cropSourceUrlRef.current);
        cropSourceUrlRef.current = '';
      }
    };
  }, []);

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
      window.dispatchEvent(new Event('profil-updated'));
      window.dispatchEvent(new Event('sifp013-roster-updated'));
      onProfileUpdated?.();
    },
    [normalizedEmail, userId, patchLocalProfile, onProfileUpdated]
  );

  // Kueri profil dikunci pada userId terverifikasi (tanpa auto-link berbasis email di klien)
  const fetchProfil = useCallback(async () => {
    if (!isSupabaseConfigured) return;

    const seq = ++fetchSeqRef.current;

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
      }
    }
  }, [userId, resolvedIsAdmin, cacheKey]);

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
      }
    };

    const handleRosterUpdate = () => {
      fetchProfil();
    };

    const unsubAnggotaEvent = onPortalEvent(PORTAL_EVENTS.ANGGOTA_UPDATED, handleRosterUpdate);

    window.addEventListener('storage', handleStorageSync);
    window.addEventListener('sifp013-roster-updated', handleRosterUpdate);
    return () => {
      unsubAnggotaEvent();
      window.removeEventListener('storage', handleStorageSync);
      window.removeEventListener('sifp013-roster-updated', handleRosterUpdate);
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
    setActiveSubTab(targetTab);
  };

  const handleCopyText = async (key, text) => {
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (!ok) return;

    setCopiedField(key);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setCopiedField('');
    }, 1800);
  };

  // Langkah 1: Validasi file gambar & buka Modal Crop (belum mengunggah ke ImgBB)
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

    if (!ALLOWED_AVATAR_MIME_TYPES.has(file.type)) {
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
      notify('File gambar tidak valid.', 'error');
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

  // Langkah 2: Unggah hasil crop 512x512 ke ImgBB via /api/upload-avatar & simpan langsung ke Supabase
  const handleConfirmCroppedAvatar = useCallback(
    async (croppedDataUrl) => {
      if (uploadingAvatarRef.current || !croppedDataUrl) return;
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

      broadcastProfileSync(cleanNick, cleanAvatar, updatedRow);
      notify('Profil disimpan.', 'sukses');
    } catch {
      notify('Gagal menyimpan profil.', 'error');
    } finally {
      savingProfilRef.current = false;
      if (isMountedRef.current) setSavingProfil(false);
    }
  };

  const triggerSendOtp = async () => {
    if (otpActionRef.current) return;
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
      if (cleanPass.length < 8) {
        notify('Sandi minimal 8 karakter.', 'error');
        return;
      }
      if (!/[A-Za-z]/.test(cleanPass) || !/\d/.test(cleanPass)) {
        notify('Sandi wajib kombinasi huruf & angka.', 'error');
        return;
      }
      const lowerPass = cleanPass.toLowerCase();
      if (WEAK_PASSWORDS.has(lowerPass)) {
        notify('Sandi terlalu umum.', 'error');
        return;
      }
      const emailPrefix = normalizedEmail.split('@')[0] || '';
      const nimStr = String(profil?.nim || '').toLowerCase();
      if (
        (emailPrefix.length >= 4 && lowerPass.includes(emailPrefix)) ||
        (nimStr.length >= 4 && lowerPass.includes(nimStr))
      ) {
        notify('Sandi dilarang memuat NIM/username.', 'error');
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
        const errMsg = String(error.message || '').toLowerCase();
        if (errMsg.includes('rate') || errMsg.includes('too many')) {
          notify('Terlalu banyak permintaan OTP. Coba lagi nanti.', 'error');
          return;
        }
        notify('Gagal mengirim OTP. Coba lagi.', 'error');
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
        if (msg.includes('already registered') || msg.includes('exists')) {
          throw new Error('Email sudah terdaftar.');
        }
        throw new Error('Gagal memperbarui keamanan akun.');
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
      window.dispatchEvent(new Event('profil-updated'));
      window.dispatchEvent(new Event('sifp013-roster-updated'));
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
        <div className="surface-card rounded-2xl p-5 sm:p-6 space-y-5" aria-hidden="true">
          <div className="flex justify-between items-center gap-3">
            <div className="h-10 w-40 rounded-xl skeleton-shimmer" />
            <div className="h-10 w-44 rounded-xl skeleton-shimmer" />
          </div>
          <div className="h-32 rounded-2xl skeleton-shimmer" />
          <div className="h-16 rounded-xl skeleton-shimmer" />
        </div>
      </div>
    );
  }

  const emailFallbackName = normalizedEmail ? normalizedEmail.split('@')[0] : 'Mahasiswa';
  const namaAsli =
    profil?.nama || (resolvedIsAdmin ? 'Administrator SIFP013' : emailFallbackName);
  const previewName = nickname.trim() || namaAsli;
  const isVerifiedIdentity = Boolean(resolvedIsAdmin || profil?.userId || profil?.verified_at);
  const passStrength = evaluatePasswordStrength(passwordBaru);
  const isPasswordMismatch =
    Boolean(passwordBaru) &&
    Boolean(konfirmasiPassword) &&
    passwordBaru.trim() !== konfirmasiPassword.trim();
  const isOtpLocked = otpAttempts >= MAX_OTP_ATTEMPTS;

  return (
    <div className="max-w-2xl mx-auto space-y-5 animate-fade-in">
      <div className="surface-card rounded-2xl overflow-hidden">
        {/* Garis Aksen Atas */}
        <div
          aria-hidden="true"
          className="h-[2.5px] w-full bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8]"
        />

        <div className="p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl badge-info flex items-center justify-center shrink-0">
                <User className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] tracking-tight">
                  Akun Saya
                </h2>
                <span className="text-[11px] font-bold text-[var(--accent-cyan)]">
                  {kodeKelas} • UNPAM
                </span>
              </div>
            </div>

            <div className="segmented-control grid grid-cols-2 w-full sm:w-auto" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeSubTab === 'profil'}
                onClick={() => handleSwitchTab('profil')}
                className={`px-4 py-2 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors duration-200 cursor-pointer ${
                  activeSubTab === 'profil'
                    ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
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
                className={`px-4 py-2 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors duration-200 cursor-pointer ${
                  activeSubTab === 'pengaturan'
                    ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Shield className="w-3.5 h-3.5" />
                <span>Keamanan</span>
              </button>
            </div>
          </div>

          {/* TAB 1: PROFIL */}
          {activeSubTab === 'profil' && (
            <form onSubmit={handleSaveCustomization} className="space-y-5 animate-fade-in">
              <div className="p-5 rounded-2xl hero-pattern hero-glow-border text-white flex flex-col sm:flex-row items-center gap-4 relative overflow-hidden">
                <div className="absolute -right-10 -top-10 w-36 h-36 rounded-full bg-[#38BDF8]/12 blur-2xl pointer-events-none" />
                <div className="relative shrink-0">
                  <SafeAvatar
                    src={avatarUrl}
                    alt={previewName}
                    className="w-20 h-20 rounded-full object-cover border-2 border-[#38BDF8] shadow-md bg-[#0F172A]"
                    fallback={
                      <div className="w-20 h-20 rounded-full bg-[#162033] text-[#38BDF8] font-extrabold text-2xl flex items-center justify-center border-2 border-[#38BDF8]/60 shadow-md">
                        {getInitials(previewName)}
                      </div>
                    }
                  />

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingAvatar}
                    aria-label="Ganti foto profil"
                    title="Ganti & potong foto"
                    className="absolute -bottom-1 -right-1 p-2 rounded-full bg-[#38BDF8] text-[#090E17] hover:bg-[#7DD3FC] shadow-md transition-all duration-200 active:scale-95 cursor-pointer disabled:opacity-60"
                  >
                    {uploadingAvatar ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Camera className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                <div className="text-center sm:text-left min-w-0 flex-1 relative">
                  <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                    <h3 className="font-extrabold text-lg truncate text-white">{previewName}</h3>
                    {isVerifiedIdentity && (
                      <span className="inline-flex items-center gap-1 text-[10px] bg-[#059669]/25 text-[#A7F3D0] border border-[#34D399]/40 px-2 py-0.5 rounded-full font-extrabold">
                        <BadgeCheck className="w-3 h-3 text-[#34D399]" />
                        <span>Terverifikasi</span>
                      </span>
                    )}
                    {nickname.trim() && (
                      <span className="text-[11px] bg-[#38BDF8]/15 text-[#38BDF8] border border-[#38BDF8]/40 px-2 py-0.5 rounded-full font-bold">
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
                    {profil?.nim && (
                      <button
                        type="button"
                        onClick={() => handleCopyText('nim', String(profil.nim))}
                        className="bg-[#818CF8]/20 hover:bg-[#818CF8]/30 border border-[#818CF8]/35 px-2.5 py-0.5 rounded-lg font-mono text-[#E0E7FF] inline-flex items-center gap-1.5 transition-colors duration-200 cursor-pointer"
                      >
                        <span>{profil.nim}</span>
                        {copiedField === 'nim' ? (
                          <Check className="w-3 h-3 text-[#34D399]" />
                        ) : (
                          <Copy className="w-3 h-3 text-[#A5B4FC]" />
                        )}
                      </button>
                    )}
                    {normalizedEmail && (
                      <button
                        type="button"
                        onClick={() => handleCopyText('email', normalizedEmail)}
                        className="bg-white/10 hover:bg-white/15 px-2.5 py-0.5 rounded-lg text-[#CBD5E1] truncate max-w-[230px] inline-flex items-center gap-1.5 transition-colors duration-200 cursor-pointer"
                      >
                        <span className="truncate">{normalizedEmail}</span>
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

              <div className="surface-subcard p-4 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="text-xs font-extrabold text-[var(--text-primary)] block">
                    Foto Profil
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    JPG / PNG / WebP • Maks. 10 MB • Crop 1:1
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleSelectAvatar}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingAvatar}
                    className="btn-primary px-3.5 py-2 text-xs"
                  >
                    {uploadingAvatar ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Crop className="w-3.5 h-3.5" />
                    )}
                    <span>{uploadingAvatar ? uploadStage || 'Mengunggah...' : 'Pilih Foto'}</span>
                  </button>

                  {avatarUrl && (
                    <button
                      type="button"
                      disabled={uploadingAvatar}
                      onClick={() => setAvatarUrl('')}
                      className="badge-danger hover:opacity-90 active:scale-95 px-3 py-2 rounded-xl text-xs font-extrabold inline-flex items-center gap-1 transition-all duration-200 cursor-pointer disabled:opacity-50"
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
                  maxLength={25}
                  value={nickname}
                  onChange={(e) => setNickname(sanitizeNickname(e.target.value))}
                  placeholder="Nama panggilan"
                  className="w-full px-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                />
              </div>

              {/* Identitas Resmi Terkunci (Read-Only Anti-Impersonation) */}
              <div className="surface-subcard p-4 rounded-xl space-y-3">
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
                      className="w-full px-3 py-2 bg-[var(--bg-muted)]/70 border border-[var(--border-subtle)] rounded-xl text-xs sm:text-sm font-extrabold text-[var(--text-secondary)] cursor-not-allowed"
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
                      className="w-full px-3 py-2 bg-[var(--bg-muted)]/70 border border-[var(--border-subtle)] rounded-xl text-xs sm:text-sm font-mono font-extrabold text-[var(--text-secondary)] cursor-not-allowed"
                    />
                  </div>
                </div>

                <p className="text-[11px] text-[var(--text-muted)]">
                  Identitas terkunci sesuai roster kelas. Hubungi pengurus jika ada kesalahan data.
                </p>
              </div>

              <div className="flex items-center gap-2.5">
                {hasProfileChanges && !savingProfil && (
                  <button
                    type="button"
                    onClick={() => {
                      setNickname(savedSnapshot.nickname);
                      setAvatarUrl(savedSnapshot.avatarUrl);
                    }}
                    className="btn-ghost px-4 py-2.5 text-xs"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                )}

                <button
                  type="submit"
                  disabled={savingProfil || uploadingAvatar || !hasProfileChanges}
                  className="btn-success flex-1 py-2.5 px-4 text-xs font-extrabold"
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

          {/* TAB 2: KEAMANAN */}
          {activeSubTab === 'pengaturan' && (
            <div className="space-y-5 animate-fade-in">
              <div className="surface-subcard p-4 rounded-xl flex items-center justify-between gap-3 text-sm">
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
                    autoComplete="email"
                    maxLength={100}
                    value={emailBaru}
                    onChange={(e) => setEmailBaru(e.target.value)}
                    disabled={otpSent}
                    placeholder="nama@email.com"
                    className="w-full px-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] disabled:bg-[var(--bg-muted)] disabled:text-[var(--text-muted)] transition-colors duration-200"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={newPassFieldId}
                      className="text-xs font-extrabold text-[var(--text-secondary)] mb-1 flex items-center gap-1.5"
                    >
                      <Lock className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>Sandi Baru</span>
                    </label>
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
                        className="w-full pl-3.5 pr-10 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] disabled:bg-[var(--bg-muted)] disabled:text-[var(--text-muted)] transition-colors duration-200"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass((prev) => !prev)}
                        aria-label={showPass ? 'Sembunyikan sandi' : 'Lihat sandi'}
                        className="w-7 h-7 rounded-full absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] flex items-center justify-center cursor-pointer transition-colors duration-200"
                      >
                        {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>

                    {passwordBaru && (
                      <div className="mt-2 space-y-1.5">
                        <div className="grid grid-cols-3 gap-1">
                          {[1, 2, 3].map((step) => (
                            <div
                              key={step}
                              className={`h-1 rounded-full transition-colors duration-200 ${
                                passStrength.score >= step
                                  ? passStrength.color
                                  : 'bg-[var(--bg-muted)]'
                              }`}
                            />
                          ))}
                        </div>
                        <span
                          className={`text-[10.5px] font-extrabold block ${passStrength.textColor}`}
                        >
                          {passStrength.label}
                        </span>
                        <div className="flex flex-wrap gap-1 text-[10px]">
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold ${
                              passStrength.checks.minLen
                                ? 'badge-success'
                                : 'bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-muted)]'
                            }`}
                          >
                            8+ Karakter
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold ${
                              passStrength.checks.mixedCase
                                ? 'badge-success'
                                : 'bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-muted)]'
                            }`}
                          >
                            Huruf Besar/Kecil
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold ${
                              passStrength.checks.number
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
                      className={`w-full px-3.5 py-2.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 disabled:bg-[var(--bg-muted)] disabled:text-[var(--text-muted)] transition-colors duration-200 ${
                        isPasswordMismatch
                          ? 'border-[#E11D48] dark:border-[#FB7185] focus:ring-rose-500/30'
                          : 'border-[var(--border-strong)] focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)]'
                      }`}
                    />
                  </div>
                </div>

                {isPasswordMismatch && (
                  <p className="text-[11px] font-bold text-[#E11D48] dark:text-[#FB7185] flex items-center gap-1">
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
                    disabled={sendingOtp || isPasswordMismatch}
                    className="btn-primary w-full py-2.5 px-4 text-xs font-extrabold"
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
                  className="surface-subcard p-4 border-[var(--accent-royal-border)] rounded-xl space-y-3 animate-fade-in"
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
                      disabled={otpCooldown > 0 || sendingOtp}
                      onClick={triggerSendOtp}
                      className="text-[11px] font-extrabold text-[var(--accent-royal)] hover:underline disabled:text-[var(--text-muted)] disabled:cursor-not-allowed cursor-pointer"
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
                    maxLength={8}
                    disabled={isOtpLocked || verifying}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    placeholder="12345678"
                    className="w-full px-4 py-2.5 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-center font-mono text-lg tracking-widest font-extrabold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] disabled:bg-[var(--bg-muted)] transition-colors duration-200"
                  />

                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={verifying || isOtpLocked || otpCode.trim().length < 8}
                      className="btn-success flex-1 py-2.5 px-4 text-xs font-extrabold"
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
                      className="btn-ghost px-4 py-2.5 text-xs"
                    >
                      Batal
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Modal Crop Foto Profil (HTML5 Canvas 1:1 -> ImgBB) */}
      <AvatarCropModal
        key={cropSourceUrl || 'closed'}
        isOpen={cropModalOpen}
        imageUrl={cropSourceUrl}
        uploadStage={uploadStage}
        isSubmitting={uploadingAvatar}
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
    status: 'pending', // 'pending' | 'authorized' | 'denied'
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

  // Early-return guard: blokir rendering & kueri sebelum identitas terkonfirmasi
  if (!hasIdentity) {
    return null;
  }

  if (isSupabaseConfigured) {
    if (sessionGuard.key !== accountKey || sessionGuard.status === 'pending') {
      return (
        <div className="max-w-2xl mx-auto">
          <div className="surface-card rounded-2xl p-6 flex items-center justify-center gap-3 text-sm font-bold text-[var(--text-primary)] animate-fade-in">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-royal)]" />
            <span>Memverifikasi sesi akun...</span>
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