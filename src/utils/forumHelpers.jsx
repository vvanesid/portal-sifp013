import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  copyToClipboard,
  normalizeEmail,
  sanitizeHttpUrl,
} from './portalUtils';
export { sanitizeAvatarUrl } from './portalUtils';
import {
  MODERATOR_EMAIL,
  getContributorProgress,
  isModeratorEmail,
} from './contributorUtils';
import ContributorBadge from '../components/ContributorBadge';
export { ContributorBadge };
import {
  Check,
  Copy,
  ExternalLink,
  Feather,
  FileText,
  Film,
  Globe,
  HelpCircle,
  Image as ImageIcon,
  Lightbulb,
  Maximize2,
  Megaphone,
  MessageSquare,
  Play,
  Share2,
  Smile,
  Sparkles,
} from 'lucide-react';

export const ADMIN_EMAIL = MODERATOR_EMAIL;
export const KATEGORI_FORUM = [
  'Semua',
  'Diskusi Umum',
  'Tanya Jawab',
  'Berbagi Info',
  'Opini & Cerita',
  'Hiburan & Santai',
  'Saran & Masukan',
];
export const DEFAULT_FORUM_CATEGORY = 'Diskusi Umum';
export const MAX_ATTACHMENTS = 4;

const VALID_GENERAL_CATEGORIES = new Set(KATEGORI_FORUM.filter((k) => k !== 'Semua'));

const LEGACY_CATEGORY_MAP = {
  diskusi: 'Diskusi Umum',
  'diskusi umum': 'Diskusi Umum',
  umum: 'Diskusi Umum',
  'tanya tugas': 'Tanya Jawab',
  'tanya jawab': 'Tanya Jawab',
  'kisi-kisi': 'Berbagi Info',
  'catatan materi': 'Berbagi Info',
  catatan: 'Berbagi Info',
  uts: 'Berbagi Info',
  uas: 'Berbagi Info',
  'berbagi info': 'Berbagi Info',
  'opini & cerita': 'Opini & Cerita',
  'hiburan & santai': 'Hiburan & Santai',
  'saran & masukan': 'Saran & Masukan',
};

const MAX_INLINE_RENDER_LEN = 12000;
const SAFE_IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-popups allow-presentation';

const TRACKING_QUERY_PARAMS = new Set([
  'igsh',
  'igshid',
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'si',
  'ref',
  'ref_src',
  'ref_url',
  'feature',
  'pp',
  's',
  'share_id',
]);

const BLOCKED_HOST_REGEX =
  /^(localhost|.*\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[::1\]|\[::\]|::1|::|::ffff:.*|fc00:.*|fd00:.*|fe80:.*)$/i;

export const UPLOAD_PLATFORMS = [
  {
    name: 'Pixeldrain',
    url: 'https://pixeldrain.com/',
    desc: 'Gambar / Video / PDF',
    badgeCls:
      'bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-strong)] hover:border-[#38BDF8] hover:text-[#0284C7] dark:hover:text-[#7DD3FC]',
  },
  {
    name: 'Catbox.moe',
    url: 'https://catbox.moe/',
    desc: 'GIF / Media',
    badgeCls:
      'bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-strong)] hover:border-[#38BDF8] hover:text-[#0284C7] dark:hover:text-[#7DD3FC]',
  },
  {
    name: 'Google Drive',
    url: 'https://drive.google.com/',
    desc: 'Dokumen / Slide',
    badgeCls:
      'bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-strong)] hover:border-[#38BDF8] hover:text-[#0284C7] dark:hover:text-[#7DD3FC]',
  },
  {
    name: 'YouTube',
    url: 'https://www.youtube.com/',
    desc: 'Video / Shorts',
    badgeCls:
      'bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-strong)] hover:border-[#38BDF8] hover:text-[#0284C7] dark:hover:text-[#7DD3FC]',
  },
  {
    name: 'Giphy',
    url: 'https://giphy.com/',
    desc: 'GIF Reaksi',
    badgeCls: 'badge-info hover:opacity-90',
  },
  {
    name: 'Instagram',
    url: 'https://www.instagram.com/',
    desc: 'Post / Reel',
    badgeCls: 'badge-info hover:opacity-90',
  },
];

/**
 * Memetakan nama kategori lama (Kisi-Kisi, Catatan Materi, Tanya Tugas, Diskusi, dll.)
 * ke 6 Kategori Umum baru secara konsisten tanpa error.
 */
export function normalizeForumCategory(rawKat) {
  const trimmed = String(rawKat || '').trim();
  if (!trimmed) return DEFAULT_FORUM_CATEGORY;
  if (trimmed === 'Semua') return 'Semua';
  if (VALID_GENERAL_CATEGORIES.has(trimmed)) return trimmed;
  const mapped = LEGACY_CATEGORY_MAP[trimmed.toLowerCase()];
  return mapped || DEFAULT_FORUM_CATEGORY;
}

export function getKategoriLabel(kat) {
  if (kat === 'Semua') return 'Semua';
  return normalizeForumCategory(kat);
}

export function getKategoriShortLabel(kat) {
  if (kat === 'Semua') return 'Semua';
  const normalized = normalizeForumCategory(kat);
  switch (normalized) {
    case 'Diskusi Umum':
      return 'Umum';
    case 'Tanya Jawab':
      return 'Tanya';
    case 'Berbagi Info':
      return 'Info';
    case 'Opini & Cerita':
      return 'Opini';
    case 'Hiburan & Santai':
      return 'Santai';
    case 'Saran & Masukan':
      return 'Saran';
    default:
      return normalized;
  }
}

export function getKategoriStyle(kat) {
  const normalized = normalizeForumCategory(kat);
  switch (normalized) {
    case 'Tanya Jawab':
      return 'badge-warning';
    case 'Berbagi Info':
      return 'badge-info';
    case 'Opini & Cerita':
      return 'bg-indigo-500/14 text-indigo-700 border-indigo-500/35 dark:bg-indigo-400/18 dark:text-indigo-300 dark:border-indigo-400/40';
    case 'Hiburan & Santai':
      return 'bg-fuchsia-500/12 text-fuchsia-700 border-fuchsia-500/35 dark:bg-fuchsia-400/16 dark:text-fuchsia-300 dark:border-fuchsia-400/35';
    case 'Saran & Masukan':
      return 'badge-success';
    case 'Diskusi Umum':
    default:
      return 'bg-[var(--bg-muted)] text-[var(--text-secondary)] border-[var(--border-subtle)]';
  }
}

export function getKategoriVisualMeta(kat) {
  const normalized = normalizeForumCategory(kat);
  switch (normalized) {
    case 'Tanya Jawab':
      return {
        Icon: HelpCircle,
        boxCls:
          'bg-gradient-to-br from-amber-500/20 via-orange-500/15 to-[#0A1326]/15 border-amber-500/35 text-amber-700 dark:text-amber-300',
        iconBgCls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
        shortTag: 'Tanya',
      };
    case 'Berbagi Info':
      return {
        Icon: Megaphone,
        boxCls:
          'bg-gradient-to-br from-sky-500/20 via-[#0EA5E9]/15 to-[#0A1326]/20 border-[#38BDF8]/40 text-[#0284C7] dark:text-[#7DD3FC]',
        iconBgCls: 'bg-sky-500/15 text-[#0284C7] dark:text-[#7DD3FC] border-[#38BDF8]/35',
        shortTag: 'Info',
      };
    case 'Opini & Cerita':
      return {
        Icon: Feather,
        boxCls:
          'bg-gradient-to-br from-indigo-500/20 via-violet-500/15 to-[#0A1326]/20 border-indigo-400/40 text-indigo-700 dark:text-indigo-300',
        iconBgCls:
          'bg-indigo-500/14 text-indigo-700 dark:text-indigo-300 border-indigo-400/35',
        shortTag: 'Opini',
      };
    case 'Hiburan & Santai':
      return {
        Icon: Smile,
        boxCls:
          'bg-gradient-to-br from-fuchsia-500/18 via-pink-500/12 to-[#0A1326]/15 border-fuchsia-400/35 text-fuchsia-700 dark:text-fuchsia-300',
        iconBgCls:
          'bg-fuchsia-500/14 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-400/35',
        shortTag: 'Santai',
      };
    case 'Saran & Masukan':
      return {
        Icon: Lightbulb,
        boxCls:
          'bg-gradient-to-br from-emerald-500/20 via-teal-500/15 to-[#0A1326]/15 border-emerald-500/35 text-emerald-700 dark:text-emerald-300',
        iconBgCls:
          'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
        shortTag: 'Saran',
      };
    case 'Diskusi Umum':
    default:
      return {
        Icon: MessageSquare,
        boxCls:
          'bg-gradient-to-br from-slate-500/18 via-sky-500/12 to-[#0A1326]/20 border-[#38BDF8]/35 text-[#0284C7] dark:text-[#7DD3FC]',
        iconBgCls: 'bg-sky-500/12 text-[#0284C7] dark:text-[#7DD3FC] border-[#38BDF8]/30',
        shortTag: 'Umum',
      };
  }
}

export function getInitials(name) {
  if (!name) return 'SI';
  const parts = String(name)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'SI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase() || 'SI';
}

export function getContributorBadge(points, email = '', isMod = false) {
  const safePoints = Math.max(0, Math.floor(Number(points) || 0));
  const isModerator = Boolean(isMod || isModeratorEmail(email));

  if (isModerator) {
    return {
      title: 'Mod Kelas',
      label: 'Mod Kelas',
      cls: 'badge-danger',
      barClass: 'from-rose-500 to-amber-400',
      level: 9,
      iconKey: 'shield',
      nextTarget: null,
      nextTier: null,
      remainingPoints: 0,
      progressPct: 100,
    };
  }

  const progress = getContributorProgress(safePoints);
  return {
    title: progress.tier.label,
    label: progress.tier.label,
    cls: progress.tier.badgeClass,
    barClass: progress.tier.barClass,
    level: progress.tier.level,
    iconKey: progress.tier.iconKey,
    nextTarget: progress.nextTarget,
    nextTier: progress.nextTier,
    remainingPoints: progress.remainingPoints,
    progressPct: progress.progressPct,
  };
}

export function formatTimeShort(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const diffSec = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000));
  if (diffSec < 60) return 'Baru';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}j`;

  const diffDays = Math.floor(diffSec / 86400);
  if (diffDays < 7) return `${diffDays}h`;

  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export function formatTimeAgo(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const diffSec = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000));
  if (diffSec < 60) return 'Baru saja';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m lalu`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}j lalu`;

  const diffDays = Math.floor(diffSec / 86400);
  if (diffDays < 7) return `${diffDays}h lalu`;

  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export function formatFullTimestamp(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('id-ID', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function parseAttachmentLinks(rawValue) {
  if (!rawValue) return [];
  if (Array.isArray(rawValue)) {
    return Array.from(
      new Set(
        rawValue
          .filter((item) => typeof item === 'string' && item.trim())
          .map((item) => item.trim())
      )
    ).slice(0, MAX_ATTACHMENTS);
  }
  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return Array.from(
            new Set(
              parsed
                .filter((item) => typeof item === 'string' && item.trim())
                .map((item) => item.trim())
            )
          ).slice(0, MAX_ATTACHMENTS);
        }
      } catch {
        // Fallback ke URL tunggal jika bukan JSON valid
      }
    }
    return [trimmed];
  }
  return [];
}

export function serializeAttachmentLinks(links) {
  const cleaned = Array.from(
    new Set(
      (Array.isArray(links) ? links : [])
        .map((l) => (typeof l === 'string' ? l.trim() : ''))
        .filter(Boolean)
    )
  ).slice(0, MAX_ATTACHMENTS);

  if (cleaned.length === 0) return null;
  if (cleaned.length === 1) return cleaned[0];
  return JSON.stringify(cleaned);
}

function stripInvisibleChars(str) {
  // eslint-disable-next-line no-control-regex
  return String(str || '').replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, '');
}

/**
 * Membersihkan parameter pelacakan (?igsh=, ?utm_*, ?fbclid=, dll.) dari URL publik.
 */
export function cleanTrackingParams(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const keysToDelete = [];
    parsed.searchParams.forEach((_, key) => {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) {
        keysToDelete.push(key);
      }
    });
    keysToDelete.forEach((key) => parsed.searchParams.delete(key));
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

export function validateThirdPartyMediaUrl(rawUrl) {
  const trimmed = stripInvisibleChars(rawUrl).trim();
  if (!trimmed) return { valid: true, url: null };

  if (trimmed.length > 2048) {
    return { valid: false, error: 'Tautan maksimal 2048 karakter.' };
  }

  if (/^(data:|blob:|file:|javascript:|vbscript:)/i.test(trimmed)) {
    return {
      valid: false,
      error: 'Skema tautan ditolak. Gunakan tautan HTTPS publik.',
    };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Format tautan tidak valid. Awali dengan https://.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'Tautan wajib menggunakan protokol https://.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Tautan berkredensial tidak diizinkan.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (BLOCKED_HOST_REGEX.test(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    return { valid: false, error: 'Host jaringan lokal tidak diizinkan.' };
  }

  if (host.endsWith('.supabase.co') && parsed.pathname.includes('/storage')) {
    return {
      valid: false,
      error: 'Gunakan tautan publik (YouTube, Instagram, Giphy, Pixeldrain, Catbox, Drive).',
    };
  }

  return { valid: true, url: cleanTrackingParams(parsed.href) };
}

export function validateAttachmentLinks(linksArray) {
  const nonEmpty = (Array.isArray(linksArray) ? linksArray : [])
    .map((l) => (typeof l === 'string' ? l.trim() : ''))
    .filter(Boolean);

  if (nonEmpty.length > MAX_ATTACHMENTS) {
    return {
      valid: false,
      error: `Maksimal ${MAX_ATTACHMENTS} lampiran.`,
    };
  }

  const normalizedLinks = [];
  const seen = new Set();

  for (let i = 0; i < nonEmpty.length; i += 1) {
    const check = validateThirdPartyMediaUrl(nonEmpty[i]);
    if (!check.valid) {
      return {
        valid: false,
        error: nonEmpty.length > 1 ? `Lampiran #${i + 1}: ${check.error}` : check.error,
      };
    }
    if (check.url && !seen.has(check.url)) {
      seen.add(check.url);
      normalizedLinks.push(check.url);
    }
  }

  return {
    valid: true,
    links: normalizedLinks,
    serialized: serializeAttachmentLinks(normalizedLinks),
  };
}

function parseYouTubeStartSeconds(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const rawT = parsed.searchParams.get('t') || parsed.searchParams.get('start');
    if (!rawT) return 0;
    if (/^\d+$/.test(rawT)) return Math.min(86400, Number(rawT));

    const match = rawT.match(/(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/i);
    if (!match) return 0;
    const hours = Number(match[1] || 0);
    const mins = Number(match[2] || 0);
    const secs = Number(match[3] || 0);
    return Math.min(86400, hours * 3600 + mins * 60 + secs);
  } catch {
    return 0;
  }
}

function extractReadableHost(rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return 'Tautan';
  }
}

function extractReadablePath(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const path = `${parsed.pathname}${parsed.search}`.replace(/^\/+/, '');
    return path ? `/${path}` : '/';
  } catch {
    return '';
  }
}

function extractGiphyId(parsedUrl) {
  const host = parsedUrl.hostname.toLowerCase();
  const segments = parsedUrl.pathname.split('/').filter(Boolean);

  if (host === 'i.giphy.com') {
    if (segments[0] === 'media' && segments[1]) {
      const candidate = segments[1].startsWith('v1.') ? segments[2] : segments[1];
      return candidate ? candidate.replace(/\.gif$/i, '') : null;
    }
    if (segments[0]) {
      return segments[0].replace(/\.gif$/i, '');
    }
  }

  if (/^media\d*\.giphy\.com$/i.test(host) && segments[0] === 'media') {
    const candidate = segments[1]?.startsWith('v1.') ? segments[2] : segments[1];
    return candidate ? candidate.replace(/\.gif$/i, '') : null;
  }

  if ((host === 'giphy.com' || host === 'www.giphy.com') && segments[0] === 'embed' && segments[1]) {
    return segments[1];
  }

  if ((host === 'giphy.com' || host === 'www.giphy.com') && segments[0] === 'gifs' && segments[1]) {
    const slugPart = segments[1];
    const parts = slugPart.split('-').filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : slugPart;
  }

  return null;
}

export function parseMediaInfo(rawUrl) {
  if (!rawUrl) return null;
  const check = validateThirdPartyMediaUrl(rawUrl);
  if (!check.valid || !check.url) return null;

  const url = check.url;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  // 1. YouTube (watch, youtu.be, shorts, embed, live) -> youtube-nocookie.com
  const ytMatch = url.match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i
  );
  if (ytMatch) {
    const videoId = ytMatch[1];
    const startSec = parseYouTubeStartSeconds(url);
    const startQuery = startSec > 0 ? `?start=${startSec}` : '';
    const isShort = /youtube\.com\/shorts\//i.test(url);
    return {
      type: 'youtube',
      platformLabel: isShort ? 'YouTube Shorts' : 'YouTube',
      embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}${startQuery}`,
      thumbUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      originalUrl: url,
      isVertical: isShort,
    };
  }

  // 2. Instagram (/p/{id}, /reel/{id}, /reels/{id}, /tv/{id})
  const igHost = parsed.hostname.toLowerCase();
  if (igHost === 'instagram.com' || igHost === 'www.instagram.com' || igHost === 'm.instagram.com') {
    const igMatch = parsed.pathname.match(
      /^\/(?:[a-zA-Z0-9_.]+\/)?(p|reel|reels|tv)\/([a-zA-Z0-9_-]+)/i
    );
    if (igMatch) {
      const rawKind = igMatch[1].toLowerCase();
      const igId = igMatch[2];
      const isReel = rawKind === 'reel' || rawKind === 'reels';
      const embedKind = isReel ? 'reel' : 'p';
      const cleanOriginal = `https://www.instagram.com/${embedKind}/${igId}/`;
      return {
        type: 'social-ig',
        platformLabel: isReel ? 'Instagram Reel' : 'Instagram',
        embedUrl: `https://www.instagram.com/${embedKind}/${igId}/embed`,
        originalUrl: cleanOriginal,
        isReel,
      };
    }
  }

  // 3. Giphy (semua format -> render ringan <img> i.giphy.com + fallback embed)
  const giphyId = extractGiphyId(parsed);
  if (giphyId && /^[a-zA-Z0-9_-]{4,64}$/.test(giphyId)) {
    const primaryGif = `https://i.giphy.com/media/${giphyId}/giphy.gif`;
    const fallbackGif = `https://media.giphy.com/media/${giphyId}/giphy.gif`;
    const iframeFallback = `https://giphy.com/embed/${giphyId}`;
    return {
      type: 'giphy',
      platformLabel: 'Giphy GIF',
      embedUrl: primaryGif,
      thumbUrl: primaryGif,
      fallbackGifUrl: fallbackGif,
      fallbackEmbedUrl: iframeFallback,
      originalUrl: url,
    };
  }

  // 4. Google Docs / Sheets / Slides
  const gdocsMatch = url.match(
    /docs\.google\.com\/(document|spreadsheets|presentation)\/d\/([a-zA-Z0-9_-]+)/i
  );
  if (gdocsMatch) {
    const docKind = gdocsMatch[1].toLowerCase();
    const docId = gdocsMatch[2];
    const kindLabelMap = {
      document: 'Google Docs',
      spreadsheets: 'Google Sheets',
      presentation: 'Google Slides',
    };
    return {
      type: 'gdrive',
      platformLabel: kindLabelMap[docKind] || 'Google Docs',
      embedUrl: `https://docs.google.com/${docKind}/d/${docId}/preview`,
      originalUrl: url,
    };
  }

  // 5. Google Drive File
  const driveMatch = url.match(
    /drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([a-zA-Z0-9_-]+)/i
  );
  if (driveMatch) {
    return {
      type: 'gdrive',
      platformLabel: 'Google Drive',
      embedUrl: `https://drive.google.com/file/d/${driveMatch[1]}/preview`,
      originalUrl: url,
    };
  }

  // 6. Pixeldrain & Tautan Media Langsung
  const pdMatch = url.match(/pixeldrain\.com\/(?:u|api\/file)\/([a-zA-Z0-9_-]+)/i);
  const directUrl = pdMatch ? `https://pixeldrain.com/api/file/${pdMatch[1]}` : url;

  if (/\.gif(\?.*)?$/i.test(directUrl)) {
    return {
      type: 'gif',
      platformLabel: 'GIF',
      embedUrl: directUrl,
      thumbUrl: directUrl,
      originalUrl: url,
    };
  }
  if (/\.(jpg|jpeg|png|webp|avif)(\?.*)?$/i.test(directUrl)) {
    return {
      type: 'image',
      platformLabel: 'Foto',
      embedUrl: directUrl,
      thumbUrl: directUrl,
      originalUrl: url,
    };
  }
  if (/\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(directUrl)) {
    return {
      type: 'video',
      platformLabel: 'Video',
      embedUrl: directUrl,
      originalUrl: url,
    };
  }
  if (/\.pdf(\?.*)?$/i.test(directUrl)) {
    return {
      type: 'pdf',
      platformLabel: 'PDF',
      embedUrl: directUrl,
      originalUrl: url,
    };
  }
  if (/\.(doc|docx|ppt|pptx|xls|xlsx)(\?.*)?$/i.test(directUrl)) {
    return {
      type: 'office',
      platformLabel: 'Dokumen',
      embedUrl: `https://docs.google.com/gview?url=${encodeURIComponent(directUrl)}&embedded=true`,
      originalUrl: url,
    };
  }

  if (pdMatch) {
    return {
      type: 'pixeldrain-auto',
      platformLabel: 'Pixeldrain',
      embedUrl: directUrl,
      thumbUrl: `https://pixeldrain.com/api/file/${pdMatch[1]}/thumbnail`,
      originalUrl: url,
    };
  }

  // 7. Tautan Web Umum -> Link Preview Card bersih
  return {
    type: 'link',
    platformLabel: extractReadableHost(url),
    readablePath: extractReadablePath(url),
    embedUrl: url,
    originalUrl: url,
  };
}

export function getAttachmentSummaryLabel(rawLinkLampiran) {
  const links = parseAttachmentLinks(rawLinkLampiran);
  if (links.length === 0) return '';
  const labels = Array.from(
    new Set(links.map((u) => parseMediaInfo(u)?.platformLabel).filter(Boolean))
  );
  return `${links.length} lampiran (${labels.join(' • ')})`;
}

export function normalizeAgreeEmails(comment, localAgreesMap) {
  const set = new Set();

  if (Array.isArray(comment?.agrees)) {
    comment.agrees.forEach((em) => {
      const normalized = normalizeEmail(em);
      if (normalized) set.add(normalized);
    });
  }

  const localEntry = localAgreesMap?.[String(comment?.thread_id)];
  if (localEntry && Array.isArray(localEntry.emails)) {
    localEntry.emails.forEach((em) => {
      const lowerEm = normalizeEmail(em);
      if (!lowerEm) return;
      if (String(localEntry.commentId) === String(comment.id)) {
        set.add(lowerEm);
      } else {
        set.delete(lowerEm);
      }
    });
  }

  return Array.from(set);
}

function getSafeExternalHref(candidateUrl) {
  const checked = sanitizeHttpUrl(candidateUrl);
  if (!checked || !checked.startsWith('https://')) return null;
  return checked;
}

function renderInlineTokens(rawStr, keyPrefix = 'seg', interactiveLinks = true) {
  const boundedText = String(rawStr || '').slice(0, MAX_INLINE_RENDER_LEN);
  const urlRegex = /(https?:\/\/[^\s<>"')]+)/g;
  const codeRegex = /(`[^`\n]{1,120}`)/g;
  const boldRegex = /(\*\*[^*\n]{1,120}\*\*)/g;
  const strikeRegex = /(~~[^~\n]{1,120}~~)/g;
  const mentionRegex = /(@[a-zA-Z0-9_.-]{2,36})/g;

  return boundedText.split(urlRegex).map((seg, idx) => {
    if (/^https?:\/\//i.test(seg)) {
      const trailingMatch = seg.match(/[.,!?;:]+$/);
      const trailingPunct = trailingMatch ? trailingMatch[0] : '';
      const rawHref = trailingPunct ? seg.slice(0, -trailingPunct.length) : seg;
      const safeHref = getSafeExternalHref(rawHref);

      if (!interactiveLinks || !safeHref) {
        return (
          <span
            key={`${keyPrefix}-urltxt-${idx}`}
            className="text-[#0284C7] dark:text-[#7DD3FC] font-semibold underline decoration-[#38BDF8]/70 break-all"
          >
            {rawHref}
            {trailingPunct}
          </span>
        );
      }

      return (
        <span key={`${keyPrefix}-urlwrap-${idx}`}>
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer nofollow"
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1 text-[var(--text-primary)] hover:text-[#0284C7] dark:hover:text-[#7DD3FC] bg-[var(--bg-muted)] hover:bg-sky-500/15 border border-[var(--border-subtle)] hover:border-[#38BDF8]/60 px-1.5 py-0.2 rounded-md font-semibold break-all transition mx-0.5 not-italic"
          >
            <span>{rawHref}</span>
            <ExternalLink className="w-3 h-3 shrink-0 inline text-[#0EA5E9] dark:text-[#38BDF8]" />
          </a>
          {trailingPunct}
        </span>
      );
    }

    return seg.split(codeRegex).map((codeSeg, cIdx) => {
      if (/^`[^`\n]{1,120}`$/.test(codeSeg)) {
        return (
          <code
            key={`${keyPrefix}-code-${idx}-${cIdx}`}
            className="px-1.5 py-0.5 mx-0.5 rounded-md bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/30 font-mono text-[11px] font-semibold not-italic"
          >
            {codeSeg.slice(1, -1)}
          </code>
        );
      }

      return codeSeg.split(boldRegex).map((boldSeg, bIdx) => {
        const isBold = /^\*\*[^*\n]{1,120}\*\*$/.test(boldSeg);
        const afterBold = isBold ? boldSeg.slice(2, -2) : boldSeg;

        const renderedChildren = afterBold.split(strikeRegex).map((strikeSeg, sIdx) => {
          const isStrike = /^~~[^~\n]{1,120}~~$/.test(strikeSeg);
          const innerText = isStrike ? strikeSeg.slice(2, -2) : strikeSeg;

          const mentionNodes = innerText.split(mentionRegex).map((part, subIdx) => {
            if (/^@[a-zA-Z0-9_.-]{2,36}$/.test(part)) {
              return (
                <span
                  key={`${keyPrefix}-m-${idx}-${cIdx}-${bIdx}-${sIdx}-${subIdx}`}
                  className="badge-info inline-block font-bold px-1.5 py-0.2 rounded-md mx-0.5 not-italic"
                >
                  {part}
                </span>
              );
            }
            return (
              <span key={`${keyPrefix}-t-${idx}-${cIdx}-${bIdx}-${sIdx}-${subIdx}`}>{part}</span>
            );
          });

          if (isStrike) {
            return (
              <del
                key={`${keyPrefix}-s-${idx}-${cIdx}-${bIdx}-${sIdx}`}
                className="text-[var(--text-muted)] decoration-[var(--text-muted)]"
              >
                {mentionNodes}
              </del>
            );
          }

          return mentionNodes;
        });

        if (isBold) {
          return (
            <strong
              key={`${keyPrefix}-b-${idx}-${cIdx}-${bIdx}`}
              className="font-extrabold text-[var(--text-primary)] not-italic"
            >
              {renderedChildren}
            </strong>
          );
        }

        return renderedChildren;
      });
    });
  });
}

export const InlineFormattedSnippet = memo(function InlineFormattedSnippet({ text }) {
  const cleaned = useMemo(() => {
    if (!text) return '';
    return String(text)
      .slice(0, 600)
      .replace(/^\s*>\s?/gm, '❝ ');
  }, [text]);

  if (!cleaned) return null;
  return <>{renderInlineTokens(cleaned, 'snip', false)}</>;
});

export const FormattedText = memo(function FormattedText({ text, maxChars = 320 }) {
  const [expanded, setExpanded] = useState(false);

  const { blocks, isTooLong } = useMemo(() => {
    if (!text) return { blocks: [], isTooLong: false };
    const safeSource = String(text).slice(0, MAX_INLINE_RENDER_LEN);
    const lines = safeSource.split('\n');
    const tooLong = safeSource.length > maxChars || lines.length > 6;

    let displayText = safeSource;
    if (tooLong && !expanded) {
      if (lines.length > 6) {
        displayText = lines.slice(0, 6).join('\n').slice(0, maxChars).trimEnd();
      } else {
        displayText = safeSource.slice(0, maxChars).trimEnd();
      }
    }

    const grouped = [];
    displayText.split('\n').forEach((line) => {
      const isQuoteLine = /^\s*>/.test(line);
      const cleanedLine = isQuoteLine ? line.replace(/^\s*>\s?/, '') : line;
      const prevBlock = grouped[grouped.length - 1];

      if (prevBlock && prevBlock.type === (isQuoteLine ? 'quote' : 'text')) {
        prevBlock.lines.push(cleanedLine);
      } else {
        grouped.push({
          type: isQuoteLine ? 'quote' : 'text',
          lines: [cleanedLine],
        });
      }
    });

    return { blocks: grouped, isTooLong: tooLong };
  }, [text, maxChars, expanded]);

  if (!text) return null;

  return (
    <>
      {blocks.map((block, bIdx) => {
        if (block.type === 'quote') {
          return (
            <blockquote
              key={`blk-q-${bIdx}`}
              className="my-1.5 pl-3 pr-2.5 py-2 rounded-r-xl rounded-l-md bg-sky-500/8 dark:bg-sky-400/10 border-l-[3px] border-[#0EA5E9] text-[var(--text-secondary)] text-[12px] sm:text-[13px] italic leading-relaxed"
            >
              {renderInlineTokens(block.lines.join('\n'), `q-${bIdx}`, true)}
            </blockquote>
          );
        }

        let joinedText = block.lines.join('\n');
        if (bIdx > 0 && blocks[bIdx - 1]?.type === 'quote') {
          joinedText = joinedText.replace(/^\n/, '');
        }
        if (!joinedText) return null;

        return (
          <span key={`blk-t-${bIdx}`}>
            {renderInlineTokens(joinedText, `t-${bIdx}`, true)}
          </span>
        );
      })}

      {isTooLong && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((prev) => !prev);
          }}
          className="ml-1.5 inline-flex items-center font-bold text-[#0284C7] dark:text-[#7DD3FC] hover:underline cursor-pointer"
        >
          {expanded ? 'Ringkas' : 'Selengkapnya'}
        </button>
      )}
    </>
  );
});

/**
 * Thumbnail persegi membulat (rounded-xl) untuk kartu thread horizontal.
 * Menampilkan pratinjau media/embed jika ada, atau visual badge kategori/semester jika teks biasa.
 */
export const ThreadSquareThumbnail = memo(function ThreadSquareThumbnail({
  rawLinkLampiran,
  kategori = DEFAULT_FORUM_CATEGORY,
  semester = 3,
  compact = false,
}) {
  const links = useMemo(() => parseAttachmentLinks(rawLinkLampiran), [rawLinkLampiran]);
  const summaryTitle = useMemo(
    () => getAttachmentSummaryLabel(rawLinkLampiran),
    [rawLinkLampiran]
  );

  const info = useMemo(() => {
    if (links.length === 0) return null;
    const parsedList = links.map((u) => parseMediaInfo(u)).filter(Boolean);
    if (parsedList.length === 0) return null;
    return parsedList.find((item) => Boolean(item.thumbUrl)) || parsedList[0];
  }, [links]);

  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [info?.thumbUrl]);

  const sizeCls = compact
    ? 'w-16 h-16 rounded-xl'
    : 'w-20 h-20 sm:w-24 sm:h-24 md:w-28 md:h-28 rounded-xl';
  const extraCount = links.length > 1 ? links.length - 1 : 0;

  if (info?.thumbUrl && !imgFailed) {
    return (
      <div
        title={summaryTitle || info.platformLabel}
        className={`relative ${sizeCls} overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-muted)] shrink-0`}
      >
        <img
          src={info.thumbUrl}
          alt={info.platformLabel || 'Lampiran'}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
          onError={() => setImgFailed(true)}
        />
        {info.type === 'youtube' && (
          <div className="absolute inset-0 bg-[#060A14]/40 flex items-center justify-center">
            <div className="w-7 h-7 rounded-full bg-rose-600/95 text-white flex items-center justify-center shadow-md">
              <Play className="w-3.5 h-3.5 fill-white ml-0.5" />
            </div>
          </div>
        )}
        {(info.type === 'gif' || info.type === 'giphy') && extraCount === 0 && (
          <span className="absolute bottom-1.5 right-1.5 bg-[#0A1326]/90 text-[#7DD3FC] border border-[#38BDF8]/45 text-[9px] font-black px-1.5 py-0.2 rounded">
            GIF
          </span>
        )}
        {extraCount > 0 && (
          <span className="absolute bottom-1.5 right-1.5 bg-[#0A1326]/90 text-[#7DD3FC] border border-[#38BDF8]/50 text-[10px] font-black px-1.5 py-0.5 rounded-md shadow tabular-nums">
            +{extraCount}
          </span>
        )}
      </div>
    );
  }

  if (info && links.length > 0) {
    const isVideo = info.type === 'video';
    const isDoc = info.type === 'gdrive' || info.type === 'pdf' || info.type === 'office';
    const isSocial = info.type === 'social-ig';
    const isGif = info.type === 'gif' || info.type === 'giphy';

    return (
      <div
        title={summaryTitle || info.platformLabel}
        className={`relative ${sizeCls} border border-[#38BDF8]/30 bg-gradient-to-br from-[#0A1326]/10 via-sky-500/10 to-[var(--bg-muted)] flex flex-col items-center justify-center gap-1 shrink-0 text-center p-2`}
      >
        {isVideo ? (
          <Film className={`${compact ? 'w-5 h-5' : 'w-6 h-6'} text-[#0EA5E9] dark:text-[#38BDF8]`} />
        ) : isGif ? (
          <Sparkles className={`${compact ? 'w-5 h-5' : 'w-6 h-6'} text-[#0EA5E9] dark:text-[#38BDF8]`} />
        ) : isSocial ? (
          <Share2 className={`${compact ? 'w-5 h-5' : 'w-6 h-6'} text-[#0284C7] dark:text-[#7DD3FC]`} />
        ) : isDoc ? (
          <FileText className={`${compact ? 'w-5 h-5' : 'w-6 h-6'} text-[#0EA5E9] dark:text-[#7DD3FC]`} />
        ) : (
          <Globe className={`${compact ? 'w-5 h-5' : 'w-6 h-6'} text-[#0EA5E9] dark:text-[#38BDF8]`} />
        )}
        <span className="text-[10px] font-extrabold text-[var(--text-primary)] leading-tight truncate max-w-full">
          {isVideo
            ? 'Video'
            : isGif
            ? 'GIF'
            : isSocial
            ? 'Instagram'
            : isDoc
            ? 'Dokumen'
            : info.platformLabel || 'Tautan'}
        </span>
        {extraCount > 0 && (
          <span className="absolute bottom-1 right-1 bg-[#0A1326]/90 text-[#7DD3FC] border border-[#38BDF8]/50 text-[9.5px] font-black px-1.5 py-0.2 rounded-md tabular-nums">
            +{extraCount}
          </span>
        )}
      </div>
    );
  }

  const visual = getKategoriVisualMeta(kategori);
  const KatIcon = visual.Icon;

  return (
    <div
      aria-hidden="true"
      className={`relative ${sizeCls} border ${visual.boxCls} flex flex-col items-center justify-center gap-1 shrink-0 text-center p-2`}
    >
      <KatIcon className={compact ? 'w-5 h-5' : 'w-6 h-6'} />
      <span className="text-[10px] font-extrabold tracking-tight leading-none truncate max-w-full">
        {visual.shortTag}
      </span>
      {!compact && (
        <span className="text-[9.5px] font-bold opacity-75 tabular-nums">
          SMT {semester || 3}
        </span>
      )}
    </div>
  );
});

export const CardMediaThumbnail = memo(function CardMediaThumbnail({ rawLinkLampiran }) {
  const links = useMemo(() => parseAttachmentLinks(rawLinkLampiran), [rawLinkLampiran]);
  if (links.length === 0) return null;
  return <ThreadSquareThumbnail rawLinkLampiran={rawLinkLampiran} compact />;
});

export const MediaEmbed = memo(function MediaEmbed({
  url,
  compact = false,
  deferEmbed = false,
  onOpenLightbox,
}) {
  const info = useMemo(() => parseMediaInfo(url), [url]);
  const [pdStage, setPdStage] = useState('image');
  const [giphyStage, setGiphyStage] = useState('primary-img');
  const [igFallback, setIgFallback] = useState(false);
  const [embedError, setEmbedError] = useState(false);
  const [activated, setActivated] = useState(!deferEmbed);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setPdStage('image');
    setGiphyStage('primary-img');
    setIgFallback(false);
    setEmbedError(false);
    setActivated(!deferEmbed);
    setCopied(false);
  }, [url, deferEmbed]);

  const handleCopyUrl = useCallback(
    async (e) => {
      e?.stopPropagation?.();
      if (!info?.originalUrl) return;
      const ok = await copyToClipboard(info.originalUrl);
      if (ok && isMountedRef.current) {
        setCopied(true);
        if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          if (isMountedRef.current) setCopied(false);
        }, 1800);
      }
    },
    [info?.originalUrl]
  );

  if (!info) return null;

  const activeType = info.type === 'pixeldrain-auto' ? pdStage : info.type;
  const isHeavyPlayer = [
    'youtube',
    'video',
    'social-ig',
    'gdrive',
    'pdf',
    'office',
  ].includes(activeType);

  if (isHeavyPlayer && !activated) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass-subtle rounded-2xl overflow-hidden border border-[var(--border-subtle)]"
      >
        {info.thumbUrl ? (
          <button
            type="button"
            onClick={() => setActivated(true)}
            className="relative w-full aspect-video bg-[#060A14] group overflow-hidden block cursor-pointer"
          >
            <img
              src={info.thumbUrl}
              alt={info.platformLabel}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover opacity-85 group-hover:opacity-95 group-hover:scale-[1.01] transition"
            />
            <div className="absolute inset-0 bg-[#060A14]/45 flex flex-col items-center justify-center gap-2">
              <div className="w-11 h-11 rounded-full bg-[#0A1326]/95 border border-[#38BDF8]/70 text-[#7DD3FC] flex items-center justify-center shadow-[0_0_20px_rgba(56,189,248,0.3)] group-hover:scale-105 transition">
                <Play className="w-5 h-5 fill-[#7DD3FC] ml-0.5" />
              </div>
              <span className="text-[11px] font-bold bg-[#0A1326]/95 text-white px-3 py-1 rounded-full border border-[#38BDF8]/35">
                Putar {info.platformLabel}
              </span>
            </div>
          </button>
        ) : (
          <div className="p-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl badge-info flex items-center justify-center shrink-0">
                {activeType === 'video' ? (
                  <Film className="w-4 h-4" />
                ) : activeType === 'social-ig' ? (
                  <Share2 className="w-4 h-4" />
                ) : activeType === 'gdrive' || activeType === 'pdf' || activeType === 'office' ? (
                  <FileText className="w-4 h-4" />
                ) : (
                  <Play className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-extrabold text-[var(--text-primary)]">
                  {info.platformLabel}
                </p>
                <p className="text-[11px] text-[var(--text-muted)] truncate max-w-[220px] sm:max-w-xs">
                  {info.originalUrl}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setActivated(true)}
                className="btn-primary px-3 py-1.5 text-xs"
              >
                <Play className="w-3 h-3 fill-current" />
                <span>Muat</span>
              </button>
              <a
                href={info.originalUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                aria-label="Buka tautan di tab baru"
                className="btn-ghost px-2.5 py-1.5 text-xs"
              >
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div onClick={(e) => e.stopPropagation()} className="space-y-2">
      {/* 1. YouTube (youtube-nocookie.com) */}
      {activeType === 'youtube' && (
        <div className="relative w-full aspect-video rounded-2xl overflow-hidden border border-[var(--border-subtle)] bg-[#060A14]">
          <iframe
            src={info.embedUrl}
            title={info.platformLabel || 'Pemutar Video YouTube'}
            className="w-full h-full"
            sandbox={SAFE_IFRAME_SANDBOX}
            referrerPolicy="no-referrer"
            loading="lazy"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>
      )}

      {/* 2. Giphy (Ringan <img> i.giphy.com -> fallback media.giphy.com -> fallback iframe) */}
      {activeType === 'giphy' && giphyStage !== 'link' && (
        <div className="liquid-glass-subtle rounded-2xl overflow-hidden border border-[var(--border-subtle)]">
          <div className="px-3 py-1.5 bg-[var(--bg-muted)]/60 border-b border-[var(--border-subtle)] flex items-center justify-between text-[11px]">
            <span className="font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#0EA5E9] dark:text-[#38BDF8]" />
              <span>Giphy GIF</span>
            </span>
            <a
              href={info.originalUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="text-[var(--text-muted)] hover:text-[#0284C7] dark:hover:text-[#7DD3FC] inline-flex items-center gap-1 font-semibold transition-colors"
            >
              <span>Giphy</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          {giphyStage === 'iframe' ? (
            <iframe
              src={info.fallbackEmbedUrl}
              title="Giphy GIF"
              className="w-full h-60 bg-[#060A14]"
              sandbox={SAFE_IFRAME_SANDBOX}
              referrerPolicy="no-referrer"
              loading="lazy"
              allowFullScreen
              onError={() => setGiphyStage('link')}
            />
          ) : (
            <img
              src={giphyStage === 'primary-img' ? info.embedUrl : info.fallbackGifUrl}
              alt="Giphy GIF"
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className={`w-full object-contain bg-black/5 dark:bg-black/30 ${
                compact ? 'max-h-56' : 'max-h-80'
              }`}
              onError={() => {
                if (giphyStage === 'primary-img') {
                  setGiphyStage('fallback-img');
                } else {
                  setGiphyStage('iframe');
                }
              }}
            />
          )}
        </div>
      )}

      {/* 3. Instagram Embed + Fallback Card Elegan */}
      {activeType === 'social-ig' && (
        <div className="liquid-glass-subtle rounded-2xl overflow-hidden border border-[var(--border-subtle)]">
          <div className="px-3.5 py-2 bg-[var(--bg-muted)]/65 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5">
              <Share2 className="w-3.5 h-3.5 text-[#0EA5E9] dark:text-[#38BDF8]" />
              <span>{info.platformLabel}</span>
            </span>
            <div className="flex items-center gap-1.5">
              {!igFallback && (
                <button
                  type="button"
                  onClick={() => setIgFallback(true)}
                  className="btn-ghost px-2 py-1 text-[11px]"
                >
                  Ringkas
                </button>
              )}
              <a
                href={info.originalUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="btn-ghost px-2.5 py-1 text-[11px]"
              >
                <span>Buka di Instagram</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>

          {igFallback ? (
            <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gradient-to-br from-[#0A1326]/90 to-[#060A14] text-white">
              <div className="space-y-1 min-w-0">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-extrabold uppercase tracking-wider text-[#7DD3FC]">
                  <Share2 className="w-3 h-3" />
                  <span>{info.platformLabel}</span>
                </span>
                <p className="text-xs text-slate-300 truncate max-w-md">{info.originalUrl}</p>
                <p className="text-[11px] text-slate-400">
                  Embed disembunyikan atau diblokir peramban.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIgFallback(false)}
                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-slate-200 transition cursor-pointer"
                >
                  Muat Embed
                </button>
                <a
                  href={info.originalUrl}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="btn-primary px-3.5 py-1.5 text-xs"
                >
                  <span>Buka</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          ) : (
            <div className="bg-white">
              <iframe
                src={info.embedUrl}
                title={info.platformLabel}
                className={`w-full ${
                  compact
                    ? 'h-[360px]'
                    : info.isReel
                    ? 'h-[480px] sm:h-[540px]'
                    : 'h-[430px] sm:h-[480px]'
                }`}
                sandbox={SAFE_IFRAME_SANDBOX}
                referrerPolicy="no-referrer"
                loading="lazy"
                allowFullScreen
                onError={() => setIgFallback(true)}
              />
            </div>
          )}
        </div>
      )}

      {/* 4. Gambar Langsung & GIF Langsung */}
      {(activeType === 'image' || activeType === 'gif') && !embedError && (
        <div className="liquid-glass-subtle rounded-2xl overflow-hidden border border-[var(--border-subtle)]">
          <div className="px-3 py-1.5 bg-[var(--bg-muted)]/60 border-b border-[var(--border-subtle)] flex items-center justify-between text-[11px]">
            <span className="font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5">
              {activeType === 'gif' ? (
                <Sparkles className="w-3.5 h-3.5 text-[#0EA5E9] dark:text-[#38BDF8]" />
              ) : (
                <ImageIcon className="w-3.5 h-3.5 text-[#0EA5E9] dark:text-[#38BDF8]" />
              )}
              <span>{info.platformLabel || (activeType === 'gif' ? 'GIF' : 'Foto')}</span>
            </span>
            <div className="flex items-center gap-2.5">
              {onOpenLightbox && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenLightbox({
                      url: info.embedUrl,
                      originalUrl: info.originalUrl,
                      label: info.platformLabel || 'Lampiran Gambar',
                    })
                  }
                  title="Perbesar"
                  className="text-[var(--text-secondary)] hover:text-[#0284C7] dark:hover:text-[#7DD3FC] inline-flex items-center gap-1 font-bold cursor-pointer transition-colors"
                >
                  <Maximize2 className="w-3 h-3" />
                  <span>Perbesar</span>
                </button>
              )}
              <a
                href={info.originalUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                aria-label="Buka gambar di tab baru"
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 font-semibold transition-colors"
              >
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>

          {onOpenLightbox ? (
            <button
              type="button"
              onClick={() =>
                onOpenLightbox({
                  url: info.embedUrl,
                  originalUrl: info.originalUrl,
                  label: info.platformLabel || 'Lampiran Gambar',
                })
              }
              title="Perbesar"
              className="block w-full cursor-zoom-in"
            >
              <img
                src={info.embedUrl}
                alt={activeType === 'gif' ? 'Lampiran GIF' : 'Lampiran gambar'}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                className={`w-full object-contain bg-black/5 dark:bg-black/30 hover:opacity-95 transition ${
                  compact ? 'max-h-56' : 'max-h-96'
                }`}
                onError={() => {
                  if (info.type === 'pixeldrain-auto') {
                    setPdStage('video');
                  } else {
                    setEmbedError(true);
                  }
                }}
              />
            </button>
          ) : (
            <a
              href={info.originalUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              title="Buka penuh"
            >
              <img
                src={info.embedUrl}
                alt={activeType === 'gif' ? 'Lampiran GIF' : 'Lampiran gambar'}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                className={`w-full object-contain bg-black/5 dark:bg-black/30 hover:opacity-95 transition ${
                  compact ? 'max-h-56' : 'max-h-96'
                }`}
                onError={() => {
                  if (info.type === 'pixeldrain-auto') {
                    setPdStage('video');
                  } else {
                    setEmbedError(true);
                  }
                }}
              />
            </a>
          )}
        </div>
      )}

      {/* 5. Video Langsung */}
      {activeType === 'video' && (
        <div className="rounded-2xl overflow-hidden border border-[var(--border-subtle)] bg-[#060A14]">
          <video
            src={info.embedUrl}
            controls
            preload="metadata"
            className="w-full max-h-96"
            onError={() => {
              if (info.type === 'pixeldrain-auto') setPdStage('pdf');
            }}
          />
        </div>
      )}

      {/* 6. Dokumen (Google Drive / Docs / PDF / Office) */}
      {(activeType === 'gdrive' || activeType === 'pdf' || activeType === 'office') && (
        <div className="liquid-glass-subtle rounded-2xl overflow-hidden border border-[var(--border-subtle)]">
          <div className="px-3.5 py-2 bg-[var(--bg-muted)]/65 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[#0EA5E9] dark:text-[#38BDF8]" />
              <span>{info.platformLabel || 'Dokumen'}</span>
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleCopyUrl}
                title="Salin tautan"
                className={`${copied ? 'btn-success' : 'btn-ghost'} px-2 py-1 text-[11px]`}
              >
                {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span className="hidden sm:inline">{copied ? 'Tersalin' : 'Salin'}</span>
              </button>
              <a
                href={info.originalUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="btn-ghost px-2.5 py-1 text-[11px]"
              >
                <span>Buka</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>
          <iframe
            src={info.embedUrl}
            title={`Pratinjau ${info.platformLabel || 'Dokumen'}`}
            className="w-full h-72 bg-white"
            sandbox={SAFE_IFRAME_SANDBOX}
            referrerPolicy="no-referrer"
            loading="lazy"
          />
        </div>
      )}

      {/* 7. Link Preview Card Bersih (Tautan Umum / Fallback) */}
      {(activeType === 'link' || embedError || (activeType === 'giphy' && giphyStage === 'link')) && (
        <div className="liquid-glass-subtle rounded-2xl p-3 border border-[var(--border-subtle)] hover:border-[#38BDF8]/55 transition flex items-center justify-between gap-3">
          <a
            href={info.originalUrl}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="flex items-center gap-3 min-w-0 flex-1 group"
          >
            <div className="w-9 h-9 rounded-xl badge-info flex items-center justify-center shrink-0">
              <Globe className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-extrabold text-[var(--text-primary)] group-hover:text-[#0284C7] dark:group-hover:text-[#7DD3FC] truncate transition-colors">
                {info.platformLabel || extractReadableHost(info.originalUrl)}
              </p>
              <p className="text-[11px] text-[var(--text-muted)] truncate">
                {info.readablePath || info.originalUrl}
              </p>
            </div>
          </a>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCopyUrl}
              aria-label="Salin tautan"
              className={`${copied ? 'btn-success' : 'btn-ghost'} px-2.5 py-1.5 text-[11px]`}
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
            <a
              href={info.originalUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              aria-label="Buka tautan"
              className="btn-ghost px-2.5 py-1.5 text-[11px]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      )}
    </div>
  );
});

export const MediaGallery = memo(function MediaGallery({
  rawLinkLampiran,
  isPreview = false,
  onOpenLightbox,
}) {
  const links = useMemo(() => parseAttachmentLinks(rawLinkLampiran), [rawLinkLampiran]);

  const { visualItems, blockItems } = useMemo(() => {
    const visuals = [];
    const blocks = [];

    links.forEach((url, idx) => {
      const info = parseMediaInfo(url);
      if (!info) return;
      const isVisual = info.type === 'image' || info.type === 'gif' || info.type === 'giphy';
      if (isVisual) {
        visuals.push({ url, idx });
      } else {
        blocks.push({ url, idx });
      }
    });

    return { visualItems: visuals, blockItems: blocks };
  }, [links]);

  if (links.length === 0) return null;

  return (
    <div className="mt-2.5 space-y-2.5">
      {visualItems.length > 0 && (
        <div
          className={
            visualItems.length > 1 ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : 'w-full'
          }
        >
          {visualItems.map((item) => (
            <MediaEmbed
              key={`vis-${item.idx}-${item.url}`}
              url={item.url}
              compact={visualItems.length > 1}
              deferEmbed={false}
              onOpenLightbox={onOpenLightbox}
            />
          ))}
        </div>
      )}

      {blockItems.length > 0 && (
        <div className="space-y-2.5">
          {blockItems.map((item, blockIdx) => (
            <MediaEmbed
              key={`blk-${item.idx}-${item.url}`}
              url={item.url}
              deferEmbed={isPreview || blockIdx > 0}
              onOpenLightbox={onOpenLightbox}
            />
          ))}
        </div>
      )}
    </div>
  );
});