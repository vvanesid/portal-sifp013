import { createHash, randomBytes } from 'node:crypto';

const DEFAULT_PRODUCTION_ORIGINS = [
  'https://portal-sifp013.vercel.app',
  'https://sifp013.vercel.app',
  'https://sysverse.site',
  'https://www.sysverse.site',
];
const DEV_LOCAL_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const TRUSTED_IMGBB_HOSTS = new Set(['i.ibb.co', 'i.ibb.co.com']);
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const MAX_RAW_BODY_BYTES = 3_200_000; // ~3.2 MB batas payload HTTP mentah
const MAX_BASE64_LENGTH = 2_800_000; // ~2.1 MB batas gambar terkompresi
const MAX_DECODED_BYTES = 2_100_000;
const MIN_IMAGE_DIMENSION = 16;
const MAX_IMAGE_DIMENSION = 4096; // Mitigasi decompression bomb
const UPLOAD_WINDOW_MS = 10 * 60 * 1000; // 10 menit
const MAX_UPLOADS_PER_USER = 6;
const MAX_UPLOADS_PER_IP = 15;
const MAX_HISTORY_ENTRIES = 1000;
const JWT_PATTERN = /^[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+$/;

const PROCESS_SALT = randomBytes(16).toString('hex');
const userUploadHistory = new Map();
const ipUploadHistory = new Map();

function isProductionRuntime() {
  const vercelEnv = String(process.env.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();
  return vercelEnv === 'production' || (vercelEnv === '' && nodeEnv === 'production');
}

function normalizeOrigin(rawOrigin, { allowLocalHttp = false } = {}) {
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

function buildAllowedOrigins() {
  const allowLocalHttp = !isProductionRuntime();
  const allowed = new Set();

  const rawEnvList = String(
    process.env.ALLOWED_ORIGINS || process.env.VITE_ALLOWED_ORIGINS || ''
  ).trim();

  if (rawEnvList) {
    rawEnvList
      .split(',')
      .map((item) => normalizeOrigin(item, { allowLocalHttp }))
      .filter(Boolean)
      .forEach((origin) => allowed.add(origin));
  }

  const vercelProdHost = String(process.env.VERCEL_PROJECT_PRODUCTION_URL || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  if (vercelProdHost) {
    const prodOrigin = normalizeOrigin(`https://${vercelProdHost}`);
    if (prodOrigin) allowed.add(prodOrigin);
  }

  if (allowed.size === 0) {
    DEFAULT_PRODUCTION_ORIGINS.forEach((origin) => {
      const normalized = normalizeOrigin(origin);
      if (normalized) allowed.add(normalized);
    });
  }

  if (allowLocalHttp) {
    DEV_LOCAL_ORIGINS.forEach((origin) => {
      const normalized = normalizeOrigin(origin, { allowLocalHttp: true });
      if (normalized) allowed.add(normalized);
    });
  }

  return allowed;
}

function validateStrictOrigin(req, allowedOrigins) {
  const allowLocalHttp = !isProductionRuntime();

  // Tolak lintas-subdomain (same-site) maupun lintas-domain (cross-site)
  const fetchSite = String(req.headers['sec-fetch-site'] || '')
    .trim()
    .toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin') {
    return { ok: false, origin: '' };
  }

  // Header Origin wajib ada pada request mutasi POST / preflight OPTIONS
  const rawOrigin = String(req.headers.origin || '').trim();
  const normalizedOrigin = normalizeOrigin(rawOrigin, { allowLocalHttp });
  if (!normalizedOrigin || !allowedOrigins.has(normalizedOrigin)) {
    return { ok: false, origin: '' };
  }

  // Pastikan host pada Origin cocok persis dengan Host server
  const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (requestHost) {
    try {
      const originHost = new URL(normalizedOrigin).host.toLowerCase();
      if (originHost !== requestHost) {
        return { ok: false, origin: '' };
      }
    } catch {
      return { ok: false, origin: '' };
    }
  }

  // Jika header Referer dikirim, origin-nya wajib cocok persis dengan Origin & allowlist
  const rawReferer = String(req.headers.referer || '').trim();
  if (rawReferer) {
    const normalizedRefererOrigin = normalizeOrigin(rawReferer, { allowLocalHttp });
    if (
      !normalizedRefererOrigin ||
      normalizedRefererOrigin !== normalizedOrigin ||
      !allowedOrigins.has(normalizedRefererOrigin)
    ) {
      return { ok: false, origin: '' };
    }
  }

  return { ok: true, origin: normalizedOrigin };
}

function safeJsonParse(raw) {
  return JSON.parse(raw, (key, value) => (FORBIDDEN_JSON_KEYS.has(key) ? undefined : value));
}

function hashIdentifier(rawValue) {
  if (!rawValue) return '';
  return createHash('sha256')
    .update(`${PROCESS_SALT}:${String(rawValue)}`)
    .digest('hex')
    .slice(0, 32);
}

// Validasi Base64 linear O(n) anti-ReDoS untuk payload gambar berukuran besar
function isValidStrictBase64(str) {
  const len = str.length;
  if (len === 0 || len % 4 !== 0) return false;

  let padCount = 0;
  if (str.charCodeAt(len - 1) === 61) {
    padCount = 1;
    if (str.charCodeAt(len - 2) === 61) {
      padCount = 2;
    }
  }

  const dataEnd = len - padCount;
  for (let i = 0; i < dataEnd; i += 1) {
    const c = str.charCodeAt(i);
    const isUpper = c >= 65 && c <= 90;
    const isLower = c >= 97 && c <= 122;
    const isDigit = c >= 48 && c <= 57;
    if (!isUpper && !isLower && !isDigit && c !== 43 && c !== 47) {
      return false;
    }
  }
  return true;
}

function pruneHistoryMap(historyMap, now) {
  if (historyMap.size <= MAX_HISTORY_ENTRIES) return;

  for (const [key, list] of historyMap.entries()) {
    const valid = list.filter((ts) => now - ts < UPLOAD_WINDOW_MS);
    if (valid.length === 0) {
      historyMap.delete(key);
    } else {
      historyMap.set(key, valid);
    }
  }

  // Hard-cap eviction jika entri aktif tetap melampaui batas memori
  while (historyMap.size > MAX_HISTORY_ENTRIES) {
    const oldestKey = historyMap.keys().next().value;
    if (oldestKey === undefined) break;
    historyMap.delete(oldestKey);
  }
}

function checkRateLimit(historyMap, key, maxRequests) {
  if (!key) return { limited: false, retryAfterSec: 0 };
  const now = Date.now();
  const timestamps = (historyMap.get(key) || []).filter(
    (ts) => now - ts < UPLOAD_WINDOW_MS
  );

  if (timestamps.length >= maxRequests) {
    historyMap.set(key, timestamps);
    const oldest = timestamps[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((UPLOAD_WINDOW_MS - (now - oldest)) / 1000));
    return { limited: true, retryAfterSec };
  }

  timestamps.push(now);
  historyMap.set(key, timestamps);
  pruneHistoryMap(historyMap, now);
  return { limited: false, retryAfterSec: 0 };
}

function extractFirstIp(headerVal) {
  const raw = String(headerVal || '').trim();
  if (!raw) return '';
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts[0].slice(0, 64) : '';
}

function getClientIp(req) {
  const vercelForwarded = extractFirstIp(req.headers['x-vercel-forwarded-for']);
  if (vercelForwarded) return vercelForwarded;

  const realIp = extractFirstIp(req.headers['x-real-ip']);
  if (realIp) return realIp;

  const forwarded = extractFirstIp(req.headers['x-forwarded-for']);
  if (forwarded) return forwarded;

  return String(req.socket?.remoteAddress || '').slice(0, 64);
}

function isValidSupabaseEndpoint(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.hostname || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:') {
      return host.endsWith('.supabase.co') && host.length > '.supabase.co'.length;
    }
    return (
      !isProductionRuntime() &&
      parsed.protocol === 'http:' &&
      (host === 'localhost' || host === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

function createPayloadTooLargeError() {
  const err = new Error('Ukuran file terlalu besar.');
  err.statusCode = 413;
  return err;
}

function readJsonBody(req) {
  const contentLength = Number(req.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > MAX_RAW_BODY_BYTES) {
    return Promise.reject(createPayloadTooLargeError());
  }

  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > MAX_RAW_BODY_BYTES) {
        return Promise.reject(createPayloadTooLargeError());
      }
      try {
        const raw = req.body.toString('utf8');
        return Promise.resolve(raw ? safeJsonParse(raw) : {});
      } catch {
        return Promise.reject(new SyntaxError('Format permintaan tidak valid.'));
      }
    }
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > MAX_RAW_BODY_BYTES) {
        return Promise.reject(createPayloadTooLargeError());
      }
      try {
        return Promise.resolve(req.body ? safeJsonParse(req.body) : {});
      } catch {
        return Promise.reject(new SyntaxError('Format permintaan tidak valid.'));
      }
    }
    return Promise.resolve(req.body);
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_RAW_BODY_BYTES) {
        req.pause?.();
        fail(createPayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? safeJsonParse(raw) : {});
      } catch {
        reject(new SyntaxError('Format permintaan tidak valid.'));
      }
    });

    req.on('aborted', () => {
      fail(new Error('Permintaan dibatalkan.'));
    });

    req.on('error', (err) => {
      fail(err);
    });
  });
}

function parseJpegDimensions(buf) {
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset + 1 < buf.length && buf[offset + 1] === 0xff) {
      offset += 1;
    }
    if (offset + 1 >= buf.length) break;

    const marker = buf[offset + 1];
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      (marker >= 0xd0 && marker <= 0xd7) ||
      marker === 0x01
    ) {
      offset += 2;
      continue;
    }
    if (offset + 4 > buf.length) break;

    const segmentLength = buf.readUInt16BE(offset + 2);
    if (segmentLength < 2) return null;

    const isSofMarker =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isSofMarker) {
      if (offset + 9 > buf.length) return null;
      const height = buf.readUInt16BE(offset + 5);
      const width = buf.readUInt16BE(offset + 7);
      return { width, height };
    }

    offset += 2 + segmentLength;
  }
  return null;
}

function parsePngDimensions(buf) {
  if (buf.length < 24) return null;
  const ihdrLength = buf.readUInt32BE(8);
  const ihdrType = buf.toString('ascii', 12, 16);
  if (ihdrLength !== 13 || ihdrType !== 'IHDR') {
    return null;
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function parseWebpDimensions(buf) {
  if (buf.length < 30) return null;
  const chunkType = buf.toString('ascii', 12, 16);

  if (chunkType === 'VP8X' && buf.length >= 30) {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { width, height };
  }

  if (chunkType === 'VP8 ' && buf.length >= 30) {
    if (buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return { width, height };
    }
  }

  if (chunkType === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { width, height };
  }

  return null;
}

function inspectImageBuffer(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > MAX_DECODED_BYTES) {
    return null;
  }

  let mime = null;
  let dims = null;

  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    mime = 'image/jpeg';
    dims = parseJpegDimensions(bytes);
  } else if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    mime = 'image/png';
    dims = parsePngDimensions(bytes);
  } else if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    mime = 'image/webp';
    dims = parseWebpDimensions(bytes);
  } else {
    return null;
  }

  if (!dims) return null;

  const validDimensions =
    dims.width >= MIN_IMAGE_DIMENSION &&
    dims.height >= MIN_IMAGE_DIMENSION &&
    dims.width <= MAX_IMAGE_DIMENSION &&
    dims.height <= MAX_IMAGE_DIMENSION;

  return { mime, validDimensions };
}

function isTrustedImgbbUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    return TRUSTED_IMGBB_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 14000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Vary', 'Origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Origin-Agent-Cluster', '?1');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  const allowedOrigins = buildAllowedOrigins();
  const originCheck = validateStrictOrigin(req, allowedOrigins);

  if (req.method === 'OPTIONS') {
    if (!originCheck.ok) {
      return res.status(403).json({ error: 'Akses ditolak.' });
    }
    res.setHeader('Access-Control-Allow-Origin', originCheck.origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With');
    res.setHeader('Access-Control-Max-Age', '600');
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json({ error: 'Metode tidak diizinkan.' });
  }

  if (!originCheck.ok) {
    return res.status(403).json({ error: 'Sumber permintaan tidak diizinkan.' });
  }

  res.setHeader('Access-Control-Allow-Origin', originCheck.origin);

  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return res.status(415).json({ error: 'Tipe konten harus application/json.' });
  }

  // Keamanan: IMGBB_API_KEY wajib dari env server (tanpa prefix VITE_)
  const imgbbApiKey = String(process.env.IMGBB_API_KEY || '').trim();
  const rawSupabaseUrl = String(
    process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
  ).trim();
  const supabaseUrl = rawSupabaseUrl.replace(/\/+$/, '');
  const supabaseAnonKey = String(
    process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || ''
  ).trim();

  if (!imgbbApiKey || !supabaseUrl || !supabaseAnonKey || !isValidSupabaseEndpoint(supabaseUrl)) {
    return res.status(500).json({ error: 'Layanan unggah belum terkonfigurasi.' });
  }

  const clientIpHash = hashIdentifier(getClientIp(req));
  const ipLimit = checkRateLimit(ipUploadHistory, clientIpHash, MAX_UPLOADS_PER_IP);
  if (ipLimit.limited) {
    res.setHeader('Retry-After', String(ipLimit.retryAfterSec));
    return res.status(429).json({
      error: 'Batas unggah jaringan tercapai. Coba lagi nanti.',
    });
  }

  const authHeader = String(req.headers.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token || token.length > 4096 || !JWT_PATTERN.test(token)) {
    return res.status(401).json({ error: 'Sesi tidak valid. Masuk ulang.' });
  }

  let authenticatedUserId = '';
  try {
    const authCheck = await fetchWithTimeout(
      `${supabaseUrl}/auth/v1/user`,
      {
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${token}`,
        },
      },
      8000
    );

    if (!authCheck.ok) {
      return res.status(401).json({ error: 'Sesi berakhir. Masuk ulang.' });
    }

    const userData = await authCheck.json().catch(() => null);
    authenticatedUserId = String(userData?.id || '').trim();
    if (!authenticatedUserId) {
      return res.status(401).json({ error: 'Akun tidak terverifikasi.' });
    }
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout ? 'Verifikasi sesi timeout.' : 'Gagal memverifikasi sesi.',
    });
  }

  const userKeyHash = hashIdentifier(authenticatedUserId);
  const userLimit = checkRateLimit(userUploadHistory, userKeyHash, MAX_UPLOADS_PER_USER);
  if (userLimit.limited) {
    res.setHeader('Retry-After', String(userLimit.retryAfterSec));
    return res.status(429).json({
      error: 'Batas unggah tercapai. Tunggu beberapa menit.',
    });
  }

  try {
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'Format permintaan tidak valid.' });
    }

    const rawImage = typeof body.image === 'string' ? body.image.trim() : '';
    if (!rawImage) {
      return res.status(400).json({ error: 'Gambar belum dipilih.' });
    }

    let declaredMime = null;
    let base64Data = '';

    if (rawImage.startsWith('data:')) {
      const commaIdx = rawImage.indexOf(',');
      if (commaIdx === -1 || commaIdx > 48) {
        return res.status(400).json({ error: 'Format gambar tidak valid.' });
      }
      const dataHeader = rawImage.slice(0, commaIdx).toLowerCase();
      if (!dataHeader.endsWith(';base64')) {
        return res.status(400).json({ error: 'Format gambar tidak valid.' });
      }
      declaredMime = dataHeader.slice(5, dataHeader.length - 7).trim();
      if (!ALLOWED_MIME_TYPES.has(declaredMime)) {
        return res.status(415).json({ error: 'Format harus JPG, PNG, atau WEBP.' });
      }
      base64Data = rawImage.slice(commaIdx + 1);
    } else {
      base64Data = rawImage;
    }

    if (base64Data.length > MAX_BASE64_LENGTH) {
      return res.status(413).json({ error: 'Ukuran gambar melebihi batas.' });
    }

    if (!isValidStrictBase64(base64Data)) {
      return res.status(400).json({ error: 'Data gambar rusak.' });
    }

    const decodedBytes = Buffer.from(base64Data, 'base64');
    const inspected = inspectImageBuffer(decodedBytes);
    if (!inspected) {
      return res.status(415).json({ error: 'Format harus JPG, PNG, atau WEBP.' });
    }

    if (!inspected.validDimensions) {
      return res.status(400).json({
        error: `Resolusi harus ${MIN_IMAGE_DIMENSION}–${MAX_IMAGE_DIMENSION} piksel.`,
      });
    }

    if (declaredMime && declaredMime !== 'image/jpg' && declaredMime !== inspected.mime) {
      return res.status(400).json({ error: 'Ekstensi dan isi file tidak cocok.' });
    }

    const safeTag = `avatar_${userKeyHash.slice(0, 12)}_${Date.now()}`;

    const formData = new FormData();
    formData.append('key', imgbbApiKey);
    formData.append('image', base64Data);
    formData.append('name', safeTag);

    const imgbbResponse = await fetchWithTimeout(
      'https://api.imgbb.com/1/upload',
      {
        method: 'POST',
        body: formData,
      },
      14000
    );

    const result = await imgbbResponse.json().catch(() => null);
    const candidateUrl = String(
      result?.data?.display_url || result?.data?.url || ''
    ).trim();

    if (!imgbbResponse.ok || !result?.success || !isTrustedImgbbUrl(candidateUrl)) {
      return res.status(502).json({ error: 'Gagal mengunggah gambar.' });
    }

    return res.status(200).json({ url: candidateUrl });
  } catch (err) {
    if (err?.statusCode === 413) {
      return res.status(413).json({ error: err.message });
    }
    if (err instanceof SyntaxError) {
      return res.status(400).json({ error: 'Format permintaan tidak valid.' });
    }
    const isTimeout = err?.name === 'AbortError';
    return res.status(isTimeout ? 504 : 500).json({
      error: isTimeout ? 'Unggahan melebihi batas waktu.' : 'Gagal memproses unggahan.',
    });
  }
}