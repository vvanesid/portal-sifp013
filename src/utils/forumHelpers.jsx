import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  copyToClipboard,
  normalizeEmail,
  sanitizeHttpUrl,
} from './portalUtils';
export { sanitizeAvatarUrl } from './portalUtils';
import {
  Award,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Maximize2,
  Play,
  Share2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';

export const ADMIN_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);
export const KATEGORI_FORUM = ['Semua', 'Kisi-Kisi', 'Catatan Materi', 'Tanya Tugas', 'Diskusi'];
export const MAX_ATTACHMENTS = 4;

const MAX_INLINE_RENDER_LEN = 12000;
const BLOCKED_HOST_REGEX =
  /^(localhost|.*\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[::1\]|\[::\]|::1|::|::ffff:.*|fc00:.*|fd00:.*|fe80:.*)$/i;

export const UPLOAD_PLATFORMS = [
  {
    name: 'Pixeldrain',
    url: 'https://pixeldrain.com/',
    desc: 'Gambar / Video / PDF',
    badgeCls:
      'bg-[#E8F0F8] text-[#0B1324] border-[#B8CCE0] hover:bg-[#0A1326] hover:text-[#7DD3FC] hover:border-[#38BDF8]',
  },
  {
    name: 'Catbox.moe',
    url: 'https://catbox.moe/',
    desc: 'GIF / Media • Maks 200MB',
    badgeCls:
      'bg-[#E8F0F8] text-[#0B1324] border-[#B8CCE0] hover:bg-[#111E38] hover:text-[#7DD3FC] hover:border-[#38BDF8]',
  },
  {
    name: 'Google Drive',
    url: 'https://drive.google.com/',
    desc: 'Dokumen / Slide / Sheet',
    badgeCls:
      'bg-[#E8F0F8] text-[#0B1324] border-[#B8CCE0] hover:bg-[#0A1326] hover:text-[#7DD3FC] hover:border-[#38BDF8]',
  },
  {
    name: 'YouTube',
    url: 'https://studio.youtube.com/',
    desc: 'Video Panjang',
    badgeCls:
      'bg-[#E8F0F8] text-[#0B1324] border-[#B8CCE0] hover:bg-[#111E38] hover:text-[#7DD3FC] hover:border-[#38BDF8]',
  },
  {
    name: 'Giphy / Tenor',
    url: 'https://giphy.com/',
    desc: 'GIF Reaksi',
    badgeCls:
      'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD] hover:bg-[#0A1326] hover:text-[#7DD3FC] hover:border-[#38BDF8]',
  },
  {
    name: 'Sosial Media',
    url: 'https://x.com/',
    desc: 'X / IG / TikTok',
    badgeCls:
      'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD] hover:bg-[#111E38] hover:text-[#7DD3FC] hover:border-[#38BDF8]',
  },
];

export function getKategoriLabel(kat) {
  switch (kat) {
    case 'Semua':
      return 'Semua';
    case 'Kisi-Kisi':
      return 'Kisi-Kisi';
    case 'Catatan Materi':
      return 'Catatan Materi';
    case 'Tanya Tugas':
      return 'Tanya Tugas';
    case 'Diskusi':
      return 'Diskusi';
    default:
      return kat || 'Diskusi';
  }
}

export function getKategoriStyle(kat) {
  switch (kat) {
    case 'Kisi-Kisi':
      return 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/45 shadow-[0_0_10px_rgba(56,189,248,0.12)]';
    case 'Catatan Materi':
      return 'bg-[#111E38] text-white border-[#38BDF8]/30';
    case 'Tanya Tugas':
      return 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]';
    default:
      return 'bg-[#E8F0F8] text-[#334155] border-[#D3E1F0]';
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
  const safePoints = Math.max(0, Number(points) || 0);
  const isModerator = Boolean(isMod || (email && normalizeEmail(email) === ADMIN_EMAIL));
  if (isModerator) {
    return {
      title: 'Mod Kelas',
      cls: 'bg-rose-50 text-rose-700 border-rose-200',
      nextTarget: null,
    };
  }
  if (safePoints >= 80) {
    return {
      title: 'Sepuh Forum',
      cls: 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/55 shadow-[0_0_10px_rgba(56,189,248,0.14)]',
      nextTarget: null,
    };
  }
  if (safePoints >= 40) {
    return {
      title: 'Suhu Materi',
      cls: 'bg-[#111E38] text-white border-[#38BDF8]/30',
      nextTarget: 80,
    };
  }
  if (safePoints >= 15) {
    return {
      title: 'Warga Aktif',
      cls: 'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD]',
      nextTarget: 40,
    };
  }
  return {
    title: 'Warga Kelas',
    cls: 'bg-[#E8F0F8] text-[#334155] border-[#D3E1F0]',
    nextTarget: 15,
  };
}

export const ContributorBadge = memo(function ContributorBadge({
  points = 0,
  email = '',
  isMod = false,
  showPoints = false,
  compact = false,
}) {
  const safePoints = Math.max(0, Number(points) || 0);
  const isAdminUser = Boolean(isMod || (email && normalizeEmail(email) === ADMIN_EMAIL));
  const badge = getContributorBadge(safePoints, email, isAdminUser);

  return (
    <span
      title={isAdminUser ? 'Moderator Portal' : `${badge.title} • ${safePoints} poin`}
      className={`inline-flex items-center gap-1 rounded-full border font-bold shrink-0 ${
        compact ? 'text-[10px] px-1.5 py-0.2' : 'text-[11px] px-2 py-0.5'
      } ${badge.cls}`}
    >
      {isAdminUser ? (
        <ShieldCheck className="w-3 h-3 shrink-0" />
      ) : (
        <Award className="w-3 h-3 shrink-0" />
      )}
      <span>{badge.title}</span>
      {showPoints && !isAdminUser && (
        <span className="opacity-75 font-extrabold tabular-nums">• {safePoints}p</span>
      )}
    </span>
  );
});

export function formatTimeShort(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diffSec < 60) return 'Baru saja';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m lalu`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}j lalu`;

  const diffDays = Math.floor(diffSec / 86400);
  if (diffDays === 1) return 'Kemarin';
  if (diffDays < 7) return `${diffDays} hari lalu`;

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

export function validateThirdPartyMediaUrl(rawUrl) {
  const trimmed = stripInvisibleChars(rawUrl).trim();
  if (!trimmed) return { valid: true, url: null };

  if (trimmed.length > 2048) {
    return { valid: false, error: 'Tautan terlalu panjang (maks 2048 karakter).' };
  }

  if (/^(data:|blob:|file:|javascript:|vbscript:)/i.test(trimmed)) {
    return {
      valid: false,
      error: 'Gunakan tautan publik (Pixeldrain, Catbox, Drive, YouTube, Giphy, atau sosmed).',
    };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Format tautan tidak valid. Gunakan awalan https://.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'Tautan harus diawali http:// atau https://.' };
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
      error: 'Gunakan tautan hosting pihak ketiga (Pixeldrain, Catbox, Drive, YouTube, Giphy).',
    };
  }

  return { valid: true, url: parsed.href };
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

export function parseMediaInfo(rawUrl) {
  if (!rawUrl) return null;
  const check = validateThirdPartyMediaUrl(rawUrl);
  if (!check.valid || !check.url) return null;

  const url = check.url;

  const ytMatch = url.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  if (ytMatch) {
    const startSec = parseYouTubeStartSeconds(url);
    const startQuery = startSec > 0 ? `?start=${startSec}` : '';
    return {
      type: 'youtube',
      platformLabel: 'YouTube',
      embedUrl: `https://www.youtube.com/embed/${ytMatch[1]}${startQuery}`,
      thumbUrl: `https://img.youtube.com/vi/${ytMatch[1]}/mqdefault.jpg`,
      originalUrl: url,
    };
  }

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

  const driveMatch = url.match(
    /drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([a-zA-Z0-9_-]+)/
  );
  if (driveMatch) {
    return {
      type: 'gdrive',
      platformLabel: 'Google Drive',
      embedUrl: `https://drive.google.com/file/d/${driveMatch[1]}/preview`,
      originalUrl: url,
    };
  }

  const giphyDirectMatch = url.match(/media\d*\.giphy\.com\/media\/([a-zA-Z0-9_-]+)/i);
  const giphyPageMatch = url.match(/giphy\.com\/gifs\/(?:.*-)?([a-zA-Z0-9_-]+)/i);
  if (giphyDirectMatch) {
    const gid = giphyDirectMatch[1];
    return {
      type: 'gif',
      platformLabel: 'GIF Giphy',
      embedUrl: `https://media.giphy.com/media/${gid}/giphy.gif`,
      thumbUrl: `https://media.giphy.com/media/${gid}/giphy.gif`,
      originalUrl: url,
    };
  }
  if (giphyPageMatch) {
    const gid = giphyPageMatch[1];
    return {
      type: 'iframe-gif',
      platformLabel: 'GIF Giphy',
      embedUrl: `https://giphy.com/embed/${gid}`,
      thumbUrl: `https://media.giphy.com/media/${gid}/giphy.gif`,
      originalUrl: url,
    };
  }

  const tenorMatch = url.match(/tenor\.com\/(?:view\/.*-|gif-)(\d+)/i);
  if (tenorMatch) {
    return {
      type: 'iframe-gif',
      platformLabel: 'GIF Tenor',
      embedUrl: `https://tenor.com/embed/${tenorMatch[1]}`,
      originalUrl: url,
    };
  }

  const xMatch = url.match(/(?:twitter\.com|x\.com)\/[a-zA-Z0-9_]+\/status\/(\d+)/i);
  if (xMatch) {
    return {
      type: 'social-x',
      platformLabel: 'Postingan X',
      embedUrl: `https://twitframe.com/show?url=${encodeURIComponent(url)}`,
      originalUrl: url,
    };
  }

  const igMatch = url.match(/instagram\.com\/(?:p|reel|tv)\/([a-zA-Z0-9_-]+)/i);
  if (igMatch) {
    return {
      type: 'social-ig',
      platformLabel: 'Instagram',
      embedUrl: `https://www.instagram.com/p/${igMatch[1]}/embed`,
      originalUrl: url,
    };
  }

  const ttMatch = url.match(/tiktok\.com\/@[a-zA-Z0-9_.]+\/video\/(\d+)/i);
  if (ttMatch) {
    return {
      type: 'social-tiktok',
      platformLabel: 'TikTok',
      embedUrl: `https://www.tiktok.com/embed/v2/${ttMatch[1]}`,
      originalUrl: url,
    };
  }

  const pdMatch = url.match(/pixeldrain\.com\/(?:u|api\/file)\/([a-zA-Z0-9_-]+)/);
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
  if (/\.(jpg|jpeg|png|webp|svg|avif)(\?.*)?$/i.test(directUrl)) {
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

  return {
    type: 'link',
    platformLabel: extractReadableHost(url),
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
  return sanitizeHttpUrl(candidateUrl);
}

function renderInlineTokens(rawStr, keyPrefix = 'seg', interactiveLinks = true) {
  const boundedText = String(rawStr || '').slice(0, MAX_INLINE_RENDER_LEN);
  const urlRegex = /(https?:\/\/[^\s<>"')]+)/g;
  const codeRegex = /(`[^`\n]{1,120}`)/g;
  const boldRegex = /(\*\*[^*\n]{1,120}\*\*)/g;
  const strikeRegex = /(~~[^~\n]{1,120}~~)/g;
  const mentionRegex = /(@[a-zA-Z0-9_.-]{2,25})/g;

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
            className="text-[#0369A1] font-semibold underline decoration-[#38BDF8]/70 break-all"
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
            className="inline-flex items-center gap-1 text-[#0B1324] hover:text-[#7DD3FC] bg-[#E8F0F8] hover:bg-[#0A1326] border border-[#B8CCE0] hover:border-[#38BDF8]/60 px-1.5 py-0.2 rounded-md font-semibold break-all transition mx-0.5 not-italic"
          >
            <span>{rawHref}</span>
            <ExternalLink className="w-3 h-3 shrink-0 inline text-[#0EA5E9]" />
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
            if (/^@[a-zA-Z0-9_.-]{2,25}$/.test(part)) {
              return (
                <span
                  key={`${keyPrefix}-m-${idx}-${cIdx}-${bIdx}-${sIdx}-${subIdx}`}
                  className="inline-block bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] font-bold px-1.5 py-0.2 rounded-md mx-0.5 not-italic"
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
                className="text-[#64748B] decoration-[#64748B]"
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
              className="font-extrabold text-[#0B1324] not-italic"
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

export const FormattedText = memo(function FormattedText({ text, maxChars = 280 }) {
  const [expanded, setExpanded] = useState(false);

  const { blocks, isTooLong } = useMemo(() => {
    if (!text) return { blocks: [], isTooLong: false };
    const safeSource = String(text).slice(0, MAX_INLINE_RENDER_LEN);
    const lines = safeSource.split('\n');
    const tooLong = safeSource.length > maxChars || lines.length > 5;

    let displayText = safeSource;
    if (tooLong && !expanded) {
      if (lines.length > 5) {
        displayText = lines.slice(0, 5).join('\n').slice(0, maxChars).trimEnd();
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
              className="my-1.5 pl-3 pr-2.5 py-2 rounded-r-xl rounded-l-md bg-[#F0F9FF]/95 border-l-[3px] border-[#0EA5E9] text-[#334155] text-[12px] sm:text-[13px] italic leading-relaxed"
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
          className="ml-1.5 inline-flex items-center font-bold text-[#0369A1] hover:text-[#0B1324] hover:underline cursor-pointer"
        >
          {expanded ? 'Ringkas' : 'Selengkapnya'}
        </button>
      )}
    </>
  );
});

export const CardMediaThumbnail = memo(function CardMediaThumbnail({ rawLinkLampiran }) {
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

  if (!info || links.length === 0) return null;

  const extraCount = links.length - 1;

  if (info.thumbUrl && !imgFailed) {
    return (
      <div
        title={summaryTitle}
        className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden border border-[#D3E1F0] bg-[#E8F0F8] shrink-0"
      >
        <img
          src={info.thumbUrl}
          alt={info.platformLabel || 'Lampiran'}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
          onError={() => setImgFailed(true)}
        />
        {info.type === 'youtube' && (
          <div className="absolute inset-0 bg-[#060A14]/45 flex items-center justify-center">
            <div className="w-6 h-6 rounded-full bg-red-600 text-white flex items-center justify-center shadow">
              <Play className="w-3 h-3 fill-white ml-0.5" />
            </div>
          </div>
        )}
        {(info.type === 'gif' || info.type === 'iframe-gif') && extraCount === 0 && (
          <span className="absolute bottom-1 right-1 bg-[#0A1326]/95 text-[#7DD3FC] border border-[#38BDF8]/45 text-[9px] font-black px-1.5 py-0.2 rounded">
            GIF
          </span>
        )}
        {extraCount > 0 && (
          <span className="absolute bottom-1 right-1 bg-[#0A1326]/95 text-[#7DD3FC] border border-[#38BDF8]/50 text-[10px] font-black px-1.5 py-0.5 rounded-md shadow tabular-nums">
            +{extraCount}
          </span>
        )}
      </div>
    );
  }

  const isVideo = info.type === 'video';
  const isDoc = info.type === 'gdrive' || info.type === 'pdf' || info.type === 'office';
  const isSocial =
    info.type === 'social-x' || info.type === 'social-ig' || info.type === 'social-tiktok';
  const isGif = info.type === 'gif' || info.type === 'iframe-gif';

  return (
    <div
      title={summaryTitle}
      className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-xl border border-[#D3E1F0] bg-[#E8F0F8] flex flex-col items-center justify-center gap-1 shrink-0 text-center p-1.5"
    >
      {isVideo ? (
        <>
          <Film className="w-5 h-5 text-[#0EA5E9]" />
          <span className="text-[10px] font-bold text-[#334155] leading-tight">Video</span>
        </>
      ) : isGif ? (
        <>
          <Sparkles className="w-5 h-5 text-[#0EA5E9]" />
          <span className="text-[10px] font-extrabold text-[#0369A1] leading-tight">GIF</span>
        </>
      ) : isSocial ? (
        <>
          <Share2 className="w-5 h-5 text-[#0369A1]" />
          <span className="text-[10px] font-bold text-[#334155] leading-tight truncate max-w-full">
            {info.platformLabel}
          </span>
        </>
      ) : isDoc ? (
        <>
          <FileText className="w-5 h-5 text-[#0A1326]" />
          <span className="text-[10px] font-bold text-[#334155] leading-tight">Dokumen</span>
        </>
      ) : (
        <>
          <Globe className="w-5 h-5 text-[#0EA5E9]" />
          <span className="text-[10px] font-bold text-[#334155] leading-tight truncate max-w-full">
            {info.platformLabel || 'Tautan'}
          </span>
        </>
      )}

      {extraCount > 0 && (
        <span className="absolute bottom-1 right-1 bg-[#0A1326]/95 text-[#7DD3FC] border border-[#38BDF8]/50 text-[10px] font-black px-1.5 py-0.5 rounded-md shadow tabular-nums">
          +{extraCount}
        </span>
      )}
    </div>
  );
});

const SAFE_IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation';

export const MediaEmbed = memo(function MediaEmbed({
  url,
  compact = false,
  deferEmbed = false,
  onOpenLightbox,
}) {
  const info = useMemo(() => parseMediaInfo(url), [url]);
  const [pdStage, setPdStage] = useState('image');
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
    'iframe-gif',
    'social-x',
    'social-ig',
    'social-tiktok',
    'gdrive',
    'pdf',
    'office',
  ].includes(activeType);

  if (isHeavyPlayer && !activated) {
    return (
      <div className="rounded-xl overflow-hidden border border-[#D3E1F0] bg-[#E8F0F8]/85">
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
              <div className="w-9 h-9 rounded-xl bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/35 flex items-center justify-center shrink-0">
                {activeType === 'video' ? (
                  <Film className="w-4 h-4" />
                ) : activeType === 'gdrive' || activeType === 'pdf' || activeType === 'office' ? (
                  <FileText className="w-4 h-4" />
                ) : (
                  <Play className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-extrabold text-[#0B1324]">{info.platformLabel}</p>
                <p className="text-[11px] text-[#64748B] truncate max-w-[230px] sm:max-w-xs">
                  {info.originalUrl}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setActivated(true)}
                className="px-3 py-1.5 rounded-lg bg-[#0A1326] hover:bg-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/40 text-xs font-bold inline-flex items-center gap-1 transition active:scale-[0.98] cursor-pointer"
              >
                <Play className="w-3 h-3 fill-[#7DD3FC]" />
                <span>Muat Pratinjau</span>
              </button>
              <a
                href={info.originalUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                aria-label="Buka tautan di tab baru"
                className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#F3F7FC] text-[#0B1324] border border-[#B8CCE0] text-xs font-bold inline-flex items-center gap-1 transition"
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
    <div className="space-y-2">
      {activeType === 'youtube' && (
        <div className="relative w-full aspect-video rounded-xl overflow-hidden border border-[#D3E1F0] bg-[#060A14]">
          <iframe
            src={info.embedUrl}
            title="Pemutar Video YouTube"
            className="w-full h-full"
            sandbox={SAFE_IFRAME_SANDBOX}
            referrerPolicy="no-referrer-when-downgrade"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>
      )}

      {(activeType === 'image' || activeType === 'gif') && !embedError && (
        <div className="rounded-xl overflow-hidden border border-[#D3E1F0] bg-[#E8F0F8]">
          <div className="px-3 py-1.5 bg-[#E8F0F8] border-b border-[#D3E1F0] flex items-center justify-between text-[11px]">
            <span className="font-bold text-[#0B1324] inline-flex items-center gap-1.5">
              {activeType === 'gif' ? (
                <Sparkles className="w-3.5 h-3.5 text-[#0EA5E9]" />
              ) : (
                <ImageIcon className="w-3.5 h-3.5 text-[#0EA5E9]" />
              )}
              <span>{info.platformLabel || (activeType === 'gif' ? 'GIF Animasi' : 'Foto')}</span>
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
                  className="text-[#334155] hover:text-[#0369A1] inline-flex items-center gap-1 font-bold cursor-pointer"
                >
                  <Maximize2 className="w-3 h-3" />
                  <span>Perbesar</span>
                </button>
              )}
              <a
                href={info.originalUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                title="Tab baru"
                aria-label="Buka gambar di tab baru"
                className="text-[#64748B] hover:text-[#0B1324] inline-flex items-center gap-1 font-semibold"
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
                className={`w-full object-contain bg-[#0A1326]/5 hover:opacity-95 transition ${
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
                className={`w-full object-contain bg-[#0A1326]/5 hover:opacity-95 transition ${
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

      {activeType === 'iframe-gif' && !embedError && (
        <div className="rounded-xl overflow-hidden border border-[#D3E1F0] bg-[#E8F0F8]">
          <div className="px-3 py-1.5 bg-[#E8F0F8] border-b border-[#D3E1F0] flex items-center justify-between text-[11px]">
            <span className="font-bold text-[#0B1324] inline-flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#0EA5E9]" />
              <span>{info.platformLabel || 'Embed GIF'}</span>
            </span>
          </div>
          <iframe
            src={info.embedUrl}
            title={info.platformLabel || 'Embed GIF'}
            className="w-full h-56 bg-white"
            sandbox={SAFE_IFRAME_SANDBOX}
            referrerPolicy="no-referrer"
            loading="lazy"
            allowFullScreen
            onError={() => setEmbedError(true)}
          />
        </div>
      )}

      {(activeType === 'social-x' || activeType === 'social-ig' || activeType === 'social-tiktok') &&
        !embedError && (
          <div className="rounded-xl overflow-hidden border border-[#D3E1F0] bg-[#E8F0F8]">
            <div className="px-3.5 py-2 bg-[#E8F0F8] border-b border-[#D3E1F0] flex items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[#0B1324] inline-flex items-center gap-1.5">
                <Share2 className="w-3.5 h-3.5 text-[#0EA5E9]" />
                <span>Embed {info.platformLabel}</span>
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  title="Salin tautan"
                  className="px-2 py-1 rounded-lg bg-white hover:bg-[#F3F7FC] text-[#334155] border border-[#B8CCE0] font-bold inline-flex items-center gap-1 shadow-2xs transition cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-3 h-3 text-emerald-600" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span className="hidden sm:inline">{copied ? 'Tersalin' : 'Salin'}</span>
                </button>
                <a
                  href={info.originalUrl}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] font-bold inline-flex items-center gap-1 shadow-2xs transition cursor-pointer"
                >
                  <span>Lihat Asli</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
            <iframe
              src={info.embedUrl}
              title={`Embed ${info.platformLabel}`}
              className={`w-full bg-white ${activeType === 'social-tiktok' ? 'h-96' : 'h-80'}`}
              sandbox={SAFE_IFRAME_SANDBOX}
              referrerPolicy="no-referrer"
              loading="lazy"
              allowFullScreen
              onError={() => setEmbedError(true)}
            />
          </div>
        )}

      {activeType === 'video' && (
        <div className="rounded-xl overflow-hidden border border-[#D3E1F0] bg-[#060A14]">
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

      {(activeType === 'gdrive' || activeType === 'pdf' || activeType === 'office') && (
        <div className="rounded-xl overflow-hidden border border-[#D3E1F0] bg-[#E8F0F8]">
          <div className="px-3.5 py-2 bg-[#E8F0F8] border-b border-[#D3E1F0] flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[#0B1324] inline-flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[#0EA5E9]" />
              <span>Pratinjau {info.platformLabel || 'Dokumen'}</span>
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleCopyUrl}
                title="Salin tautan"
                className="px-2 py-1 rounded-lg bg-white hover:bg-[#F3F7FC] text-[#334155] border border-[#B8CCE0] font-bold inline-flex items-center gap-1 shadow-2xs transition cursor-pointer"
              >
                {copied ? (
                  <Check className="w-3 h-3 text-emerald-600" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span className="hidden sm:inline">{copied ? 'Tersalin' : 'Salin'}</span>
              </button>
              <a
                href={info.originalUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] font-bold inline-flex items-center gap-1 shadow-2xs transition cursor-pointer"
              >
                <span>Tab Baru</span>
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

      {(activeType === 'link' || embedError) && (
        <div className="inline-flex flex-wrap items-center gap-1.5 max-w-full">
          <a
            href={info.originalUrl}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="inline-flex items-center gap-1.5 text-xs font-bold bg-[#E8F0F8] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] px-3 py-1.5 rounded-xl border border-[#B8CCE0] hover:border-[#38BDF8]/50 transition cursor-pointer break-all"
          >
            <Globe className="w-3.5 h-3.5 shrink-0 text-[#0EA5E9]" />
            <span className="truncate max-w-xs sm:max-w-md">{info.originalUrl}</span>
            <ExternalLink className="w-3 h-3 shrink-0 opacity-75" />
          </a>
          <button
            type="button"
            onClick={handleCopyUrl}
            title="Salin tautan"
            className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-[#F3F7FC] text-[#334155] border border-[#D3E1F0] text-xs font-bold inline-flex items-center gap-1 transition cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                <span className="text-emerald-700">Tersalin</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Salin</span>
              </>
            )}
          </button>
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
      const isVisual = info.type === 'image' || info.type === 'gif';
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
    <div className="mt-3 space-y-3">
      {visualItems.length > 0 && (
        <div
          className={
            visualItems.length > 1 ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : 'max-w-2xl'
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