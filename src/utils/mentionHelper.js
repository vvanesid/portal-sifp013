import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  normalizeEmail,
  sanitizeAvatarUrl,
  sanitizePlainText,
} from './portalUtils';

export const MAX_MENTIONS_PER_POST = 10;
const MAX_HANDLE_LEN = 36;
const SAFE_EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

export function buildMentionHandle(rawName) {
  const clean = sanitizePlainText(rawName || '', { maxLen: 100, preserveNewlines: false })
    .toLowerCase()
    .replace(/[^a-z0-9\s._-]/g, '')
    .trim()
    .replace(/\s+/g, '.');

  if (!clean) return '';
  return clean.slice(0, MAX_HANDLE_LEN).replace(/^\.+|\.+$/g, '');
}

// Normalisasi daftar kandidat mention dengan prinsip minimalisasi data (UU PDP)
export function normalizeMentionCandidates(members = []) {
  if (!Array.isArray(members)) return [];
  const seenHandles = new Set();
  const list = [];

  for (const row of members) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;

    const nim = sanitizePlainText(String(row.nim ?? ''), {
      maxLen: 30,
      preserveNewlines: false,
    });
    if (nim.toUpperCase().startsWith('EXT-')) continue;

    const nama = sanitizePlainText(row.nama || row.nama_lengkap || row.name || '', {
      maxLen: 120,
      preserveNewlines: false,
    });
    if (!nama) continue;

    const preferredAlias = sanitizePlainText(
      row.handle || row.nickname || row.username || '',
      { maxLen: 60, preserveNewlines: false }
    );
    let handle = buildMentionHandle(preferredAlias || nama);
    if (!handle || handle.length < 2) {
      handle = buildMentionHandle(nama);
    }
    if (!handle || handle.length < 2) continue;

    if (seenHandles.has(handle)) {
      const altHandle = buildMentionHandle(nama);
      if (altHandle && altHandle.length >= 2 && !seenHandles.has(altHandle)) {
        handle = altHandle;
      } else {
        const suffix = nim ? nim.slice(-3) : String(list.length + 1);
        handle = `${handle.slice(0, MAX_HANDLE_LEN - 4)}.${suffix}`;
      }
    }
    if (seenHandles.has(handle)) continue;
    seenHandles.add(handle);

    list.push({
      id: String(row.id ?? (nim || handle)),
      nama,
      handle,
      nim,
      avatarUrl: sanitizeAvatarUrl(row.avatar_url || row.author_avatar || ''),
    });
  }

  return list.sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
}

// Pemindaian linear anti-ReDoS: deteksi @mention aktif di posisi kursor tanpa salah memicu email
export function getActiveMentionQuery(text, cursorPosition) {
  if (typeof text !== 'string' || text.length === 0) return null;
  const pos =
    typeof cursorPosition === 'number' && cursorPosition >= 0
      ? Math.min(cursorPosition, text.length)
      : text.length;

  let atIndex = -1;
  for (let i = pos - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch === '@') {
      atIndex = i;
      break;
    }
    if (!/[a-zA-Z0-9._-]/.test(ch)) {
      return null;
    }
    if (pos - i > MAX_HANDLE_LEN) {
      return null;
    }
  }

  if (atIndex === -1) return null;

  // Pastikan karakter sebelum '@' adalah awal teks, spasi, newline, atau tanda kurung buka
  if (atIndex > 0) {
    const prevChar = text[atIndex - 1];
    if (!/[\s([{\n]/.test(prevChar)) {
      return null;
    }
  }

  const query = text.slice(atIndex + 1, pos);
  return {
    startIndex: atIndex,
    endIndex: pos,
    query: query.toLowerCase(),
  };
}

export function filterMentionCandidates(candidates = [], query = '', limit = 6) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const q = String(query || '')
    .trim()
    .toLowerCase();
  const safeLimit = Math.max(1, Math.min(15, Number(limit) || 6));

  if (!q) return candidates.slice(0, safeLimit);

  const startsWith = [];
  const contains = [];

  for (const c of candidates) {
    const h = (c.handle || '').toLowerCase();
    const n = (c.nama || c.label || '').toLowerCase();
    const sub = (c.subLabel || '').toLowerCase();
    const nim = (c.nim || '').toLowerCase();

    if (h.startsWith(q) || n.startsWith(q) || (nim && nim.startsWith(q))) {
      startsWith.push(c);
    } else if (
      h.includes(q) ||
      n.includes(q) ||
      (sub && sub.includes(q)) ||
      (nim && nim.includes(q))
    ) {
      contains.push(c);
    }
  }

  return [...startsWith, ...contains].slice(0, safeLimit);
}

export function insertMentionAtCursor(text, cursorPosition, candidate) {
  const source = typeof text === 'string' ? text : '';
  const active = getActiveMentionQuery(source, cursorPosition);
  const handle = buildMentionHandle(candidate?.handle || candidate?.nama || candidate?.label || '');

  if (!handle) {
    return {
      nextText: source,
      nextCursor: typeof cursorPosition === 'number' ? cursorPosition : source.length,
    };
  }

  const insertion = `@${handle} `;
  if (!active) {
    const prefix = source && !/\s$/.test(source) ? `${source} ` : source;
    const nextText = `${prefix}${insertion}`;
    return { nextText, nextCursor: nextText.length };
  }

  const before = source.slice(0, active.startIndex);
  const after = source.slice(active.endIndex);
  const nextText = `${before}${insertion}${after}`;
  const nextCursor = before.length + insertion.length;

  return { nextText, nextCursor };
}

export function extractMentions(text, candidates = []) {
  if (typeof text !== 'string' || !text.includes('@')) return [];
  const regex = /(?:^|[\s([{])@([a-zA-Z0-9._-]{2,36})/g;
  const foundHandles = new Set();
  let match;

  while ((match = regex.exec(text)) !== null) {
    const handle = String(match[1] || '').toLowerCase();
    if (handle) {
      foundHandles.add(handle);
    }
    if (foundHandles.size >= MAX_MENTIONS_PER_POST) break;
  }

  if (foundHandles.size === 0) return [];

  if (!Array.isArray(candidates) || candidates.length === 0) {
    return Array.from(foundHandles);
  }

  return candidates.filter((c) => {
    const primaryHandle = (c.handle || '').toLowerCase();
    const fallbackNameHandle = buildMentionHandle(c.nama || c.label || '');
    const nimKey = String(c.nim || '')
      .trim()
      .toLowerCase();
    return (
      foundHandles.has(primaryHandle) ||
      (fallbackNameHandle && foundHandles.has(fallbackNameHandle)) ||
      (nimKey && foundHandles.has(nimKey))
    );
  });
}

function buildHandleEmailLookup(mahasiswaMap) {
  const lookup = new Map();
  if (!mahasiswaMap || typeof mahasiswaMap !== 'object' || Array.isArray(mahasiswaMap)) {
    return lookup;
  }

  const registerKey = (rawKey, email) => {
    const clean = String(rawKey || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '');
    if (clean.length >= 2 && !lookup.has(clean)) {
      lookup.set(clean, email);
    }
  };

  Object.entries(mahasiswaMap).forEach(([mapKey, mhs]) => {
    if (!mhs || typeof mhs !== 'object') return;
    const email = normalizeEmail(mhs.email || mapKey);
    if (!email || !SAFE_EMAIL_RE.test(email)) return;

    const firstToken = (val) =>
      String(val || '')
        .trim()
        .split(/\s+/)[0] || '';

    registerKey(firstToken(mhs.nickname), email);
    registerKey(buildMentionHandle(mhs.nickname), email);
    registerKey(firstToken(mhs.username), email);
    registerKey(buildMentionHandle(mhs.username), email);
    registerKey(firstToken(mhs.nama), email);
    registerKey(buildMentionHandle(mhs.nama), email);
    if (mhs.nim) {
      registerKey(String(mhs.nim), email);
    }
    registerKey(email.split('@')[0], email);
  });

  return lookup;
}

/**
 * Mengekstrak & memetakan @mention (@nama, @nickname, @username, @nim) pada teks
 * menjadi daftar email mahasiswa valid yang terdeduplikasi untuk kolom mentioned_emails (text[]).
 */
export function resolveMentionedEmails(text, mahasiswaMap = {}, { excludeEmail = '' } = {}) {
  const handles = extractMentions(text);
  if (handles.length === 0) return [];

  const handleLookup = buildHandleEmailLookup(mahasiswaMap);
  const cleanExclude = normalizeEmail(excludeEmail);
  const resolved = new Set();

  for (let i = 0; i < handles.length; i += 1) {
    const handle = String(handles[i] || '').toLowerCase();
    const matchedEmail = handleLookup.get(handle);
    if (!matchedEmail || !SAFE_EMAIL_RE.test(matchedEmail)) continue;
    if (cleanExclude && matchedEmail === cleanExclude) continue;
    resolved.add(matchedEmail);
    if (resolved.size >= MAX_MENTIONS_PER_POST) break;
  }

  return Array.from(resolved);
}

// Kirim notifikasi personal forum (balasan, @mention, solusi) ke portal_notifications & forum_notifications
export async function sendForumNotifications({
  senderEmail,
  senderName,
  thread,
  content = '',
  type = 'reply',
  targetEmail = '',
  mahasiswaMap = {},
  isAnonymous = false,
} = {}) {
  if (!isSupabaseConfigured || !thread || thread.id === null || thread.id === undefined) {
    return { sent: 0 };
  }

  const threadIdStr = String(thread.id).trim();
  if (!threadIdStr) return { sent: 0 };

  try {
    const { data: sessionRes } = await supabase.auth.getSession();
    const sessionEmail = normalizeEmail(sessionRes?.session?.user?.email || senderEmail);
    if (!sessionEmail || !SAFE_EMAIL_RE.test(sessionEmail)) {
      return { sent: 0 };
    }

    const effectiveAnonymous = Boolean(isAnonymous || (type === 'post' && thread.is_anonymous));
    const cleanSenderName = effectiveAnonymous
      ? 'Mahasiswa Anonim'
      : sanitizePlainText(senderName || sessionEmail.split('@')[0] || 'Anggota Kelas', {
          maxLen: 80,
          preserveNewlines: false,
        }) || 'Anggota Kelas';

    const cleanThreadTitle =
      sanitizePlainText(thread.judul || 'Diskusi Forum', {
        maxLen: 140,
        preserveNewlines: false,
      }) || 'Diskusi Forum';

    const cleanSnippet = sanitizePlainText(content || '', {
      maxLen: 180,
      preserveNewlines: false,
    });

    const recipientsMap = new Map();
    const maxRecipients = MAX_MENTIONS_PER_POST + 1;

    const addRecipient = (rawEmail, notifType, titleText, msgText) => {
      if (recipientsMap.size >= maxRecipients) return;
      const email = normalizeEmail(rawEmail);
      if (!email || email === 'all' || email === sessionEmail || !SAFE_EMAIL_RE.test(email)) {
        return;
      }
      if (!recipientsMap.has(email)) {
        recipientsMap.set(email, {
          type: notifType,
          title: titleText,
          message: msgText,
        });
      }
    };

    if (type === 'solution') {
      addRecipient(
        targetEmail,
        'solution',
        `Jawaban Terpilih: ${cleanThreadTitle}`,
        `${cleanSenderName} menandai jawabanmu sebagai solusi.`
      );
    } else {
      if (type === 'reply') {
        addRecipient(
          thread.author_email,
          'reply',
          `Balasan baru di "${cleanThreadTitle}"`,
          cleanSnippet
            ? `${cleanSenderName}: ${cleanSnippet}`
            : `${cleanSenderName} membalas diskusimu.`
        );
      }

      const mentionedEmails = resolveMentionedEmails(content, mahasiswaMap, {
        excludeEmail: sessionEmail,
      });

      const isPrivatePost = type === 'post' && Boolean(thread.is_mention_only);
      mentionedEmails.forEach((matchedEmail) => {
        addRecipient(
          matchedEmail,
          'mention',
          isPrivatePost
            ? `${cleanSenderName} mengirim diskusi khusus untukmu`
            : `${cleanSenderName} menyebutmu di "${cleanThreadTitle}"`,
          cleanSnippet ||
            (isPrivatePost
              ? `Diskusi privat: ${cleanThreadTitle}`
              : `${cleanSenderName} menyebutmu di forum.`)
        );
      });
    }

    if (recipientsMap.size === 0) {
      return { sent: 0 };
    }

    const portalRows = [];
    const forumRows = [];

    recipientsMap.forEach((meta, recipientEmail) => {
      portalRows.push({
        category: 'forum',
        type: meta.type,
        recipient_email: recipientEmail,
        sender_email: sessionEmail,
        sender_name: cleanSenderName,
        title: sanitizePlainText(meta.title, { maxLen: 160, preserveNewlines: false }),
        message: sanitizePlainText(meta.message, { maxLen: 220, preserveNewlines: false }),
        target_tab: 'forum',
        target_id: threadIdStr,
        is_read: false,
        read_by: [],
      });

      forumRows.push({
        recipient_email: recipientEmail,
        sender_email: sessionEmail,
        sender_name: cleanSenderName,
        type: meta.type,
        thread_id: threadIdStr,
        thread_title: cleanThreadTitle,
        snippet: cleanSnippet || null,
        is_read: false,
      });
    });

    await Promise.allSettled([
      supabase.from('portal_notifications').insert(portalRows),
      supabase.from('forum_notifications').insert(forumRows),
    ]);

    return { sent: portalRows.length };
  } catch {
    return { sent: 0 };
  }
}