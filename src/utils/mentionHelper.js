import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  normalizeEmail,
  resolveCanonicalDisplayName,
  sanitizeAvatarUrl,
  sanitizePlainText,
} from './portalUtils';
import { MODERATOR_EMAIL, isModeratorEmail } from './contributorUtils';

export const MAX_MENTIONS_PER_POST = 10;
const MAX_HANDLE_LEN = 36;
const SAFE_EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const MENTION_TOKEN_CHAR_RE = /[a-zA-Z0-9._-]/;
const MENTION_PREFIX_BOUNDARY_RE = /[\s([{\n]/;
const ANONYMOUS_LABEL_SET = new Set([
  'anonim',
  'mahasiswa anonim',
  'anonim (anda)',
  'anonymous',
]);

function isAnonymousIdentityLabel(rawName) {
  const clean = String(rawName || '').trim().toLowerCase();
  return !clean || ANONYMOUS_LABEL_SET.has(clean);
}

export function buildMentionHandle(rawName) {
  const clean = sanitizePlainText(rawName || '', { maxLen: 100, preserveNewlines: false })
    .toLowerCase()
    .replace(/[^a-z0-9\s._-]/g, '')
    .trim()
    .replace(/\s+/g, '_');

  if (!clean) return '';
  return clean.slice(0, MAX_HANDLE_LEN).replace(/^[._-]+|[._-]+$/g, '');
}

/**
 * Membangun direktori @mention terikat identitas penuh (user_id / handle unik tanpa spasi).
 * - Menggunakan display name panggilan publik yang aman (tidak membocorkan nama legal kapital penuh).
 * - Mengecualikan akun eksternal (EXT-) dan entitas anonim.
 * - Menyimpan lookup email di struktur internal terpisah untuk kebutuhan RLS is_mention_only.
 */
export function buildMentionDirectory(
  mahasiswaMap = {},
  { adminEmail = MODERATOR_EMAIL, rolesByEmail = {} } = {}
) {
  const candidates = [];
  const byHandle = new Map();
  const aliasMap = new Map();
  const emailByHandle = new Map();
  const seenHandles = new Set();
  const seenEmails = new Set();

  const registerAlias = (rawAlias, entry, { overwrite = false } = {}) => {
    const clean = String(rawAlias || '')
      .trim()
      .toLowerCase()
      .replace(/^@+/, '')
      .replace(/[^a-z0-9._-]/g, '');
    if (clean.length < 2) return;
    if (overwrite || !aliasMap.has(clean)) {
      aliasMap.set(clean, entry);
    }
  };

  const addEntry = ({
    id,
    userId = null,
    email = '',
    nim = '',
    nama = '',
    nickname = '',
    username = '',
    avatarUrl = '',
    role = 'Anggota',
    isMod = false,
    preferredHandle = '',
  }) => {
    const cleanEmail = normalizeEmail(email);
    const cleanNim = sanitizePlainText(String(nim || ''), {
      maxLen: 30,
      preserveNewlines: false,
    });
    if (cleanNim.toUpperCase().startsWith('EXT-')) return;

    const cleanNama = sanitizePlainText(nama || '', {
      maxLen: 120,
      preserveNewlines: false,
    });
    const cleanNick = sanitizePlainText(nickname || '', {
      maxLen: 50,
      preserveNewlines: false,
    });
    const cleanUser = sanitizePlainText(username || '', {
      maxLen: 50,
      preserveNewlines: false,
    });

    const publicDisplayName = resolveCanonicalDisplayName(
      { nickname: cleanNick, username: cleanUser, nama: cleanNama },
      null,
      cleanEmail,
      '',
      { maxLen: 60 }
    );

    if (!publicDisplayName || isAnonymousIdentityLabel(publicDisplayName)) return;
    if (cleanEmail && seenEmails.has(cleanEmail)) return;

    let handle = buildMentionHandle(
      preferredHandle || cleanUser || cleanNick || publicDisplayName
    );
    if (!handle || handle.length < 2) {
      handle = buildMentionHandle(publicDisplayName);
    }
    if (!handle || handle.length < 2) return;

    if (seenHandles.has(handle)) {
      const fullHandle = buildMentionHandle(publicDisplayName);
      if (fullHandle && fullHandle.length >= 2 && !seenHandles.has(fullHandle)) {
        handle = fullHandle;
      } else {
        const suffix = cleanNim
          ? cleanNim.slice(-3)
          : String(userId || candidates.length + 1).slice(0, 4);
        handle = `${handle.slice(0, MAX_HANDLE_LEN - 5)}_${suffix}`;
      }
    }
    if (seenHandles.has(handle)) return;

    seenHandles.add(handle);
    if (cleanEmail) seenEmails.add(cleanEmail);

    const subParts = [];
    if (role && role !== 'Anggota') subParts.push(role);
    if (cleanNim) subParts.push(cleanNim);

    const uiEntry = {
      id: String(id || userId || cleanNim || handle),
      userId: typeof userId === 'string' && userId.trim() ? userId.trim() : null,
      handle,
      nama: publicDisplayName,
      label: publicDisplayName,
      shortLabel: publicDisplayName,
      nickname: cleanNick,
      username: cleanUser,
      nim: cleanNim,
      role,
      isMod: Boolean(isMod),
      subLabel: subParts.join(' • '),
      avatarUrl: sanitizeAvatarUrl(avatarUrl || '') || null,
    };

    candidates.push(uiEntry);
    byHandle.set(handle, uiEntry);
    if (cleanEmail && SAFE_EMAIL_RE.test(cleanEmail)) {
      emailByHandle.set(handle, cleanEmail);
    }

    registerAlias(handle, uiEntry, { overwrite: true });
    registerAlias(buildMentionHandle(publicDisplayName), uiEntry);
    if (cleanNama) registerAlias(buildMentionHandle(cleanNama), uiEntry);
    if (cleanUser) registerAlias(buildMentionHandle(cleanUser), uiEntry);
    if (cleanNick) registerAlias(buildMentionHandle(cleanNick), uiEntry);
    if (cleanNim) registerAlias(cleanNim, uiEntry);

    const firstToken = (val) =>
      String(val || '')
        .trim()
        .split(/\s+/)[0] || '';
    registerAlias(firstToken(cleanNick), uiEntry);
    registerAlias(firstToken(cleanUser), uiEntry);
    registerAlias(firstToken(cleanNama), uiEntry);

    if (cleanEmail) {
      registerAlias(cleanEmail.split('@')[0], uiEntry);
    }

    if (isMod) {
      registerAlias('admin', uiEntry, { overwrite: true });
      registerAlias('admin_sifp013', uiEntry, { overwrite: true });
      registerAlias('mod', uiEntry, { overwrite: true });
    }
  };

  // 1. Pastikan entri Mod Kelas / Admin selalu terikat ke handle kanonik @admin_sifp013
  const cleanAdminEmail = normalizeEmail(adminEmail || MODERATOR_EMAIL);
  const adminRecord =
    cleanAdminEmail &&
    mahasiswaMap &&
    typeof mahasiswaMap === 'object' &&
    !Array.isArray(mahasiswaMap)
      ? mahasiswaMap[cleanAdminEmail] || null
      : null;

  if (cleanAdminEmail && SAFE_EMAIL_RE.test(cleanAdminEmail)) {
    addEntry({
      id: adminRecord?.id || 'mod-admin-sifp013',
      userId: adminRecord?.userId || null,
      email: cleanAdminEmail,
      nim: adminRecord?.nim || '',
      nama: adminRecord?.nama || 'Admin SIFP013',
      nickname: adminRecord?.nickname || 'Admin SIFP013',
      username: 'admin_sifp013',
      avatarUrl: adminRecord?.avatar_url || '',
      role: 'Mod Kelas',
      isMod: true,
      preferredHandle: 'admin_sifp013',
    });
  }

  // 2. Daftarkan seluruh anggota kelas internal dari mahasiswaMap
  if (mahasiswaMap && typeof mahasiswaMap === 'object' && !Array.isArray(mahasiswaMap)) {
    const entries = Object.entries(mahasiswaMap).sort((a, b) => {
      const nameA = String(a[1]?.nickname || a[1]?.username || a[1]?.nama || '').toLowerCase();
      const nameB = String(b[1]?.nickname || b[1]?.username || b[1]?.nama || '').toLowerCase();
      return nameA.localeCompare(nameB, 'id');
    });

    entries.forEach(([mapKey, mhs]) => {
      if (!mhs || typeof mhs !== 'object') return;
      const cleanEmail = normalizeEmail(mhs.email || mapKey);
      const isMod = isModeratorEmail(cleanEmail);
      const roleLabel = isMod
        ? 'Mod Kelas'
        : sanitizePlainText(rolesByEmail?.[cleanEmail] || mhs.role || mhs.jabatan || '', {
            maxLen: 40,
            preserveNewlines: false,
          }) || 'Anggota';

      addEntry({
        id: mhs.id ?? mhs.userId ?? mhs.nim ?? cleanEmail,
        userId: mhs.userId || null,
        email: cleanEmail,
        nim: mhs.nim || '',
        nama: mhs.nama || '',
        nickname: mhs.nickname || '',
        username: mhs.username || '',
        avatarUrl: mhs.avatar_url || '',
        role: roleLabel,
        isMod,
        preferredHandle: isMod ? 'admin_sifp013' : '',
      });
    });
  }

  const resolveToken = (rawToken) => {
    const clean = String(rawToken || '')
      .trim()
      .toLowerCase()
      .replace(/^@+/, '')
      .replace(/[^a-z0-9._-]/g, '');
    if (clean.length < 2) return null;
    const entry = byHandle.get(clean) || aliasMap.get(clean) || null;
    if (!entry) return null;
    return {
      ...entry,
      email: emailByHandle.get(entry.handle) || '',
    };
  };

  return {
    candidates,
    byHandle,
    aliasMap,
    emailByHandle,
    resolveToken,
  };
}

export function resolveMentionTarget(rawToken, mentionDirectory) {
  if (!mentionDirectory || typeof mentionDirectory.resolveToken !== 'function') {
    return null;
  }
  return mentionDirectory.resolveToken(rawToken);
}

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

    const publicDisplayName = resolveCanonicalDisplayName(
      {
        nickname: row.nickname || '',
        username: row.username || '',
        nama: row.nama || row.nama_lengkap || row.name || '',
      },
      null,
      row.email || '',
      '',
      { maxLen: 60 }
    );
    if (!publicDisplayName || isAnonymousIdentityLabel(publicDisplayName)) continue;

    const preferredAlias = sanitizePlainText(
      row.handle || row.username || row.nickname || '',
      { maxLen: 60, preserveNewlines: false }
    );
    let handle = buildMentionHandle(preferredAlias || publicDisplayName);
    if (!handle || handle.length < 2) {
      handle = buildMentionHandle(publicDisplayName);
    }
    if (!handle || handle.length < 2) continue;

    if (seenHandles.has(handle)) {
      const altHandle = buildMentionHandle(publicDisplayName);
      if (altHandle && altHandle.length >= 2 && !seenHandles.has(altHandle)) {
        handle = altHandle;
      } else {
        const suffix = nim ? nim.slice(-3) : String(list.length + 1);
        handle = `${handle.slice(0, MAX_HANDLE_LEN - 4)}_${suffix}`;
      }
    }
    if (seenHandles.has(handle)) continue;
    seenHandles.add(handle);

    list.push({
      id: String(row.id ?? (nim || handle)),
      userId: typeof row.userId === 'string' && row.userId.trim() ? row.userId.trim() : null,
      nama: publicDisplayName,
      label: publicDisplayName,
      shortLabel: publicDisplayName,
      handle,
      nim,
      role: sanitizePlainText(row.role || row.jabatan || 'Anggota', {
        maxLen: 40,
        preserveNewlines: false,
      }),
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
    if (!MENTION_TOKEN_CHAR_RE.test(ch)) {
      return null;
    }
    if (pos - i > MAX_HANDLE_LEN) {
      return null;
    }
  }

  if (atIndex === -1) return null;

  if (atIndex > 0 && !MENTION_PREFIX_BOUNDARY_RE.test(text[atIndex - 1])) {
    return null;
  }

  const query = text.slice(atIndex + 1, pos);
  return {
    startIndex: atIndex,
    endIndex: pos,
    query: query.toLowerCase(),
  };
}

/**
 * Menyaring kandidat @mention dengan prioritas opsional untuk peserta yang sudah terlibat di thread.
 */
export function filterMentionCandidates(
  candidates = [],
  query = '',
  limit = 6,
  { priorityHandles = null } = {}
) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const q = String(query || '')
    .trim()
    .toLowerCase();
  const safeLimit = Math.max(1, Math.min(15, Number(limit) || 6));

  const prioritySet =
    priorityHandles instanceof Set
      ? priorityHandles
      : Array.isArray(priorityHandles)
      ? new Set(priorityHandles.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean))
      : null;

  const isPriority = (c) =>
    Boolean(prioritySet && prioritySet.size > 0 && prioritySet.has((c.handle || '').toLowerCase()));

  if (!q) {
    if (!prioritySet || prioritySet.size === 0) return candidates.slice(0, safeLimit);
    const prioritized = [];
    const others = [];
    for (const c of candidates) {
      if (isPriority(c)) prioritized.push(c);
      else others.push(c);
    }
    return [...prioritized, ...others].slice(0, safeLimit);
  }

  const priorityStarts = [];
  const startsWith = [];
  const priorityContains = [];
  const contains = [];

  for (const c of candidates) {
    const h = (c.handle || '').toLowerCase();
    const n = (c.nama || c.label || '').toLowerCase();
    const nick = (c.nickname || c.shortLabel || '').toLowerCase();
    const role = (c.role || '').toLowerCase();
    const sub = (c.subLabel || '').toLowerCase();
    const nim = (c.nim || '').toLowerCase();
    const prio = isPriority(c);

    if (
      h.startsWith(q) ||
      n.startsWith(q) ||
      (nick && nick.startsWith(q)) ||
      (nim && nim.startsWith(q))
    ) {
      if (prio) priorityStarts.push(c);
      else startsWith.push(c);
    } else if (
      h.includes(q) ||
      n.includes(q) ||
      (nick && nick.includes(q)) ||
      (role && role.includes(q)) ||
      (sub && sub.includes(q)) ||
      (nim && nim.includes(q))
    ) {
      if (prio) priorityContains.push(c);
      else contains.push(c);
    }
  }

  return [...priorityStarts, ...startsWith, ...priorityContains, ...contains].slice(0, safeLimit);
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

/**
 * Mengekstrak & memetakan @mention menjadi daftar email mahasiswa valid yang terdeduplikasi.
 * Menerima `mentionDirectory` opsional untuk menghindari rebuild berulang.
 */
export function resolveMentionedEmails(
  text,
  mahasiswaMap = {},
  { excludeEmail = '', adminEmail = MODERATOR_EMAIL, mentionDirectory = null } = {}
) {
  const handles = extractMentions(text);
  if (handles.length === 0) return [];

  const directory =
    mentionDirectory && typeof mentionDirectory.resolveToken === 'function'
      ? mentionDirectory
      : buildMentionDirectory(mahasiswaMap, { adminEmail });
  const cleanExclude = normalizeEmail(excludeEmail);
  const resolved = new Set();

  for (let i = 0; i < handles.length; i += 1) {
    const target = directory.resolveToken(handles[i]);
    const matchedEmail = normalizeEmail(target?.email || '');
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
  mentionDirectory = null,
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
      : sanitizePlainText(senderName || sessionEmail.split('@')[0] || 'Anggota', {
          maxLen: 80,
          preserveNewlines: false,
        }) || 'Anggota';

    const cleanThreadTitle =
      sanitizePlainText(thread.judul || 'Diskusi', {
        maxLen: 140,
        preserveNewlines: false,
      }) || 'Diskusi';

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
        `Solusi: ${cleanThreadTitle}`,
        `${cleanSenderName} menandai jawabanmu.`
      );
    } else {
      if (type === 'reply') {
        addRecipient(
          thread.author_email,
          'reply',
          `Balasan di "${cleanThreadTitle}"`,
          cleanSnippet
            ? `${cleanSenderName}: ${cleanSnippet}`
            : `${cleanSenderName} membalas diskusimu.`
        );
      }

      const mentionedEmails = resolveMentionedEmails(content, mahasiswaMap, {
        excludeEmail: sessionEmail,
        mentionDirectory,
      });

      const isPrivatePost = type === 'post' && Boolean(thread.is_mention_only);
      mentionedEmails.forEach((matchedEmail) => {
        addRecipient(
          matchedEmail,
          'mention',
          isPrivatePost
            ? `Diskusi privat dari ${cleanSenderName}`
            : `${cleanSenderName} menyebutmu di "${cleanThreadTitle}"`,
          cleanSnippet ||
            (isPrivatePost
              ? `Privat: ${cleanThreadTitle}`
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