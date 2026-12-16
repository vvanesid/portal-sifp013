import {
  normalizeEmail,
  sanitizeAvatarUrl,
  sanitizePlainText,
} from './portalUtils';

export { sanitizeAvatarUrl };

export const MODERATOR_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const SCORE_MIN_LENGTHS = {
  THREAD: 20,
  REPLY: 15,
};

export const SCORE_WEIGHTS = {
  THREAD: 5,
  REPLY: 2,
  UPVOTE: 3,
  LIKE: 3,
  SOLUTION: 15,
};

// 8 jenjang kontributor progresif (diurutkan dari tertinggi ke terendah untuk lookup cepat)
export const CONTRIBUTOR_TIERS = [
  {
    id: 'sepuh_forum',
    level: 8,
    minScore: 800,
    maxScore: null,
    nextScore: null,
    label: 'Sepuh Forum',
    iconKey: 'crown',
    badgeClass:
      'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/65 shadow-[0_0_12px_rgba(56,189,248,0.18)] dark:bg-sky-400/20 dark:text-[#7DD3FC] dark:border-[#38BDF8]/60',
    barClass: 'from-[#0284C7] via-[#38BDF8] to-[#7DD3FC]',
  },
  {
    id: 'mentor_kelas',
    level: 7,
    minScore: 500,
    maxScore: 799,
    nextScore: 800,
    label: 'Mentor Kelas',
    iconKey: 'graduation',
    badgeClass:
      'bg-amber-500/15 text-amber-800 border-amber-500/45 dark:bg-amber-400/18 dark:text-amber-300 dark:border-amber-400/45',
    barClass: 'from-amber-500 via-amber-400 to-yellow-300',
  },
  {
    id: 'suhu_materi',
    level: 6,
    minScore: 300,
    maxScore: 499,
    nextScore: 500,
    label: 'Suhu Materi',
    iconKey: 'flame',
    badgeClass:
      'bg-indigo-500/14 text-indigo-800 border-indigo-500/40 dark:bg-indigo-400/18 dark:text-indigo-300 dark:border-indigo-400/45',
    barClass: 'from-indigo-500 via-sky-500 to-cyan-400',
  },
  {
    id: 'penyumbang_materi',
    level: 5,
    minScore: 180,
    maxScore: 299,
    nextScore: 300,
    label: 'Penyumbang Materi',
    iconKey: 'book',
    badgeClass:
      'bg-sky-500/15 text-[#0369A1] border-[#38BDF8]/50 dark:bg-sky-400/18 dark:text-[#7DD3FC] dark:border-[#38BDF8]/45',
    barClass: 'from-[#0284C7] via-[#0EA5E9] to-[#38BDF8]',
  },
  {
    id: 'rekan_diskusi',
    level: 4,
    minScore: 100,
    maxScore: 179,
    nextScore: 180,
    label: 'Rekan Diskusi',
    iconKey: 'message',
    badgeClass:
      'bg-teal-500/14 text-teal-800 border-teal-500/40 dark:bg-teal-400/16 dark:text-teal-300 dark:border-teal-400/40',
    barClass: 'from-teal-500 to-cyan-400',
  },
  {
    id: 'kontributor_muda',
    level: 3,
    minScore: 50,
    maxScore: 99,
    nextScore: 100,
    label: 'Kontributor Muda',
    iconKey: 'sprout',
    badgeClass:
      'bg-emerald-500/14 text-emerald-800 border-emerald-500/40 dark:bg-emerald-400/16 dark:text-emerald-300 dark:border-emerald-400/40',
    barClass: 'from-emerald-500 to-teal-400',
  },
  {
    id: 'pengamat_aktif',
    level: 2,
    minScore: 20,
    maxScore: 49,
    nextScore: 50,
    label: 'Pengamat Aktif',
    iconKey: 'compass',
    badgeClass:
      'bg-[#F0F9FF] text-[#0369A1] border-[#BAE6FD] dark:bg-sky-500/12 dark:text-sky-300 dark:border-sky-400/30',
    barClass: 'from-sky-500 to-sky-300',
  },
  {
    id: 'warga_baru',
    level: 1,
    minScore: 0,
    maxScore: 19,
    nextScore: 20,
    label: 'Warga Baru',
    iconKey: 'user',
    badgeClass:
      'bg-[var(--bg-muted)] text-[var(--text-secondary)] border-[var(--border-subtle)]',
    barClass: 'from-slate-500 to-sky-400',
  },
];

export function isModeratorEmail(email = '') {
  const clean = normalizeEmail(email);
  return Boolean(clean && clean === MODERATOR_EMAIL);
}

export function calculateContributorScore({
  threadsCount = 0,
  repliesCount = 0,
  upvotesCount,
  likesCount = 0,
  solvedCount = 0,
} = {}) {
  const t = Math.max(0, Math.min(2000, Number(threadsCount) || 0));
  const r = Math.max(0, Math.min(10000, Number(repliesCount) || 0));
  const v = Math.max(
    0,
    Math.min(20000, Number(upvotesCount !== undefined ? upvotesCount : likesCount) || 0)
  );
  const s = Math.max(0, Math.min(2000, Number(solvedCount) || 0));

  return (
    t * SCORE_WEIGHTS.THREAD +
    r * SCORE_WEIGHTS.REPLY +
    v * SCORE_WEIGHTS.UPVOTE +
    s * SCORE_WEIGHTS.SOLUTION
  );
}

export function getContributorTier(score = 0) {
  const numericScore = Math.max(0, Math.floor(Number(score) || 0));
  for (let i = 0; i < CONTRIBUTOR_TIERS.length; i += 1) {
    if (numericScore >= CONTRIBUTOR_TIERS[i].minScore) {
      return CONTRIBUTOR_TIERS[i];
    }
  }
  return CONTRIBUTOR_TIERS[CONTRIBUTOR_TIERS.length - 1];
}

export function getContributorProgress(score = 0) {
  const currentPoints = Math.max(0, Math.floor(Number(score) || 0));
  const tier = getContributorTier(currentPoints);
  const nextTier =
    tier.nextScore !== null
      ? CONTRIBUTOR_TIERS.find((item) => item.minScore === tier.nextScore) || null
      : null;

  if (!nextTier || tier.nextScore === null) {
    return {
      tier,
      nextTier: null,
      currentPoints,
      nextTarget: null,
      remainingPoints: 0,
      progressPct: 100,
    };
  }

  const span = Math.max(1, tier.nextScore - tier.minScore);
  const gainedInTier = Math.max(0, currentPoints - tier.minScore);
  const remainingPoints = Math.max(0, tier.nextScore - currentPoints);
  const progressPct = Math.min(100, Math.max(4, Math.round((gainedInTier / span) * 100)));

  return {
    tier,
    nextTier,
    currentPoints,
    nextTarget: tier.nextScore,
    remainingPoints,
    progressPct,
  };
}

/**
 * Menghitung jumlah upvote/persetujuan unik dari pengguna lain (anti self-upvote & duplikasi).
 */
export function countValidExternalVotes(voters, authorEmail = '') {
  if (!Array.isArray(voters) || voters.length === 0) return 0;
  const cleanAuthor = normalizeEmail(authorEmail);
  const uniqueVoters = new Set();

  for (let i = 0; i < voters.length; i += 1) {
    const voter = normalizeEmail(voters[i]);
    if (!voter) continue;
    if (cleanAuthor && voter === cleanAuthor) continue;
    uniqueVoters.add(voter);
  }

  return uniqueVoters.size;
}

function getSubstantiveLength(rawText, maxLen = 5000) {
  if (typeof rawText !== 'string' || !rawText) return 0;
  return sanitizePlainText(rawText, { maxLen, preserveNewlines: false }).length;
}

function resolveAuthorKey(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return '';

  const email = normalizeEmail(record.author_email || record.email || '');
  if (email && !FORBIDDEN_KEYS.has(email)) return `email:${email}`;

  const nim = sanitizePlainText(String(record.author_nim || record.nim || ''), {
    maxLen: 30,
    preserveNewlines: false,
  }).toUpperCase();
  if (nim) return `nim:${nim}`;

  const uid = sanitizePlainText(
    String(record.author_id || record.userId || record.user_id || ''),
    { maxLen: 80, preserveNewlines: false }
  );
  if (uid) return `uid:${uid}`;

  if (record.is_anonymous) return '';

  const name = sanitizePlainText(
    String(record.author_name || record.nama_penulis || record.nama || ''),
    { maxLen: 120, preserveNewlines: false }
  ).toLowerCase();
  if (name && name !== 'mahasiswa' && name !== 'anonim' && name !== 'mahasiswa anonim') {
    return `name:${name}`;
  }

  return '';
}

// Bangun peringkat kontributor tanpa menyimpan PII sensitif maupun membocorkan akun yang hanya anonim (UU PDP)
export function buildContributorLeaderboard(threads = [], replies = [], { limit = 10 } = {}) {
  const map = new Map();
  const threadAuthorById = new Map();
  const solutionIds = new Set();

  const ensureEntry = (record, key) => {
    const isAnon = Boolean(record?.is_anonymous);
    if (!map.has(key)) {
      map.set(key, {
        key,
        name: isAnon
          ? 'Mahasiswa'
          : sanitizePlainText(
              String(record.author_name || record.nama_penulis || record.nama || 'Mahasiswa'),
              { maxLen: 120, preserveNewlines: false }
            ) || 'Mahasiswa',
        nim: isAnon
          ? ''
          : sanitizePlainText(String(record.author_nim || record.nim || ''), {
              maxLen: 30,
              preserveNewlines: false,
            }),
        avatarUrl: isAnon
          ? ''
          : sanitizeAvatarUrl(record.author_avatar || record.avatar_url || ''),
        threadsCount: 0,
        qualifyingThreadsCount: 0,
        repliesCount: 0,
        qualifyingRepliesCount: 0,
        likesCount: 0,
        solvedCount: 0,
        publicActivityCount: 0,
        score: 0,
        rank: 0,
        tier: CONTRIBUTOR_TIERS[CONTRIBUTOR_TIERS.length - 1],
      });
    } else if (!isAnon) {
      const existing = map.get(key);
      if (existing.name === 'Mahasiswa') {
        const nextName = sanitizePlainText(
          String(record.author_name || record.nama_penulis || record.nama || ''),
          { maxLen: 120, preserveNewlines: false }
        );
        if (nextName) existing.name = nextName;
      }
      if (!existing.avatarUrl && (record.author_avatar || record.avatar_url)) {
        existing.avatarUrl = sanitizeAvatarUrl(record.author_avatar || record.avatar_url);
      }
      if (!existing.nim && (record.author_nim || record.nim)) {
        existing.nim = sanitizePlainText(String(record.author_nim || record.nim), {
          maxLen: 30,
          preserveNewlines: false,
        });
      }
    }
    return map.get(key);
  };

  if (Array.isArray(threads)) {
    threads.forEach((th) => {
      if (!th || typeof th !== 'object') return;
      const authorEmail = normalizeEmail(th.author_email || '');
      if (th.id !== null && th.id !== undefined && authorEmail) {
        threadAuthorById.set(String(th.id), authorEmail);
      }
      if (th.solution_comment_id) {
        solutionIds.add(String(th.solution_comment_id));
      }

      const key = resolveAuthorKey(th);
      if (!key || (authorEmail && authorEmail === MODERATOR_EMAIL)) return;
      const entry = ensureEntry(th, key);

      const contentLen = getSubstantiveLength(th.konten || th.content || '', 5000);
      entry.threadsCount += 1;
      if (!th.is_anonymous) {
        entry.publicActivityCount += 1;
      }
      if (contentLen >= SCORE_MIN_LENGTHS.THREAD) {
        entry.qualifyingThreadsCount += 1;
      }

      const validVotes = Array.isArray(th.upvotes)
        ? countValidExternalVotes(th.upvotes, authorEmail)
        : Array.isArray(th.liked_by)
        ? countValidExternalVotes(th.liked_by, authorEmail)
        : Math.max(0, Number(th.likes_count ?? th.likes) || 0);
      entry.likesCount += validVotes;
    });
  }

  if (Array.isArray(replies)) {
    replies.forEach((rep) => {
      if (!rep || typeof rep !== 'object') return;
      const authorEmail = normalizeEmail(rep.author_email || '');
      const key = resolveAuthorKey(rep);
      if (!key || (authorEmail && authorEmail === MODERATOR_EMAIL)) return;
      const entry = ensureEntry(rep, key);

      const threadOwner = threadAuthorById.get(String(rep.thread_id || '')) || '';
      const isOwnThread = Boolean(authorEmail && threadOwner && authorEmail === threadOwner);
      const contentLen = getSubstantiveLength(rep.konten || rep.content || '', 3000);

      entry.repliesCount += 1;
      if (!rep.is_anonymous) {
        entry.publicActivityCount += 1;
      }
      if (!isOwnThread && contentLen >= SCORE_MIN_LENGTHS.REPLY) {
        entry.qualifyingRepliesCount += 1;
      }

      const isSol =
        Boolean(rep.is_solution || rep.is_accepted) ||
        (rep.id !== null && rep.id !== undefined && solutionIds.has(String(rep.id)));
      if (isSol) {
        entry.solvedCount += 1;
      }

      const validVotes = Array.isArray(rep.agrees)
        ? countValidExternalVotes(rep.agrees, authorEmail)
        : Array.isArray(rep.liked_by)
        ? countValidExternalVotes(rep.liked_by, authorEmail)
        : Math.max(0, Number(rep.likes_count ?? rep.likes) || 0);
      entry.likesCount += validVotes;
    });
  }

  const ranked = Array.from(map.values())
    .map((item) => {
      const score = calculateContributorScore({
        threadsCount: item.qualifyingThreadsCount,
        repliesCount: item.qualifyingRepliesCount,
        upvotesCount: item.likesCount,
        solvedCount: item.solvedCount,
      });
      return {
        ...item,
        score,
        tier: getContributorTier(score),
      };
    })
    .filter((item) => item.score > 0 && item.publicActivityCount > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.solvedCount !== a.solvedCount) return b.solvedCount - a.solvedCount;
      if (b.likesCount !== a.likesCount) return b.likesCount - a.likesCount;
      if (b.repliesCount !== a.repliesCount) return b.repliesCount - a.repliesCount;
      return a.name.localeCompare(b.name, 'id');
    });

  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 10));
  return ranked.slice(0, safeLimit).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
}

/**
 * Membangun peta skor & klasemen kontributor forum berbasis aturan anti-farming:
 * - Thread berbobot (>= 20 karakter): +5p
 * - Komentar substantif di thread orang lain (>= 15 karakter): +2p
 * - Upvote / Setuju valid dari user lain (terdeduplikasi): +3p
 * - Jawaban ditandai Terjawab (is_solved): +15p
 *
 * Kontribusi anonim tetap dihitung adil pada `scoreMap` pemilik akun,
 * namun akun yang hanya berkontribusi secara anonim tidak ditampilkan di papan `ranking` publik.
 */
export function buildContributorMap(threads = [], comments = [], mahasiswaMap = {}) {
  const scoreMap = {};
  const solutionIds = new Set();
  const threadAuthorById = new Map();

  if (Array.isArray(threads)) {
    threads.forEach((t) => {
      if (!t || typeof t !== 'object') return;
      if (t.solution_comment_id) {
        solutionIds.add(String(t.solution_comment_id));
      }
      if (t.id !== null && t.id !== undefined) {
        const cleanAuthor = normalizeEmail(t.author_email);
        if (cleanAuthor) {
          threadAuthorById.set(String(t.id), cleanAuthor);
        }
      }
    });
  }

  const safeMhsMap =
    mahasiswaMap && typeof mahasiswaMap === 'object' && !Array.isArray(mahasiswaMap)
      ? mahasiswaMap
      : {};

  const ensureAuthor = (email, fallbackName, isAnonymous = false) => {
    const cleanEmail = normalizeEmail(email);
    const cleanFallback = isAnonymous
      ? ''
      : sanitizePlainText(String(fallbackName || ''), {
          maxLen: 120,
          preserveNewlines: false,
        });
    const key = cleanEmail || cleanFallback.toLowerCase();
    if (!key || FORBIDDEN_KEYS.has(key)) return null;

    if (!Object.prototype.hasOwnProperty.call(scoreMap, key)) {
      const mhs =
        cleanEmail && Object.prototype.hasOwnProperty.call(safeMhsMap, cleanEmail)
          ? safeMhsMap[cleanEmail]
          : null;
      const displayName =
        sanitizePlainText(
          String(mhs?.nickname || mhs?.username || cleanFallback || mhs?.nama || 'Anggota Kelas'),
          { maxLen: 120, preserveNewlines: false }
        ) || 'Anggota Kelas';

      scoreMap[key] = {
        key,
        email: cleanEmail,
        name: displayName,
        avatarUrl: sanitizeAvatarUrl(mhs?.avatar_url || ''),
        points: 0,
        threadsCount: 0,
        qualifyingThreadsCount: 0,
        repliesCount: 0,
        qualifyingRepliesCount: 0,
        likesCount: 0,
        solvedCount: 0,
        publicActivityCount: 0,
        rank: 0,
        tier: CONTRIBUTOR_TIERS[CONTRIBUTOR_TIERS.length - 1],
      };
    }
    return scoreMap[key];
  };

  if (Array.isArray(threads)) {
    threads.forEach((t) => {
      if (!t || typeof t !== 'object') return;
      const isAnon = Boolean(t.is_anonymous);
      const entry = ensureAuthor(t.author_email, t.author_name, isAnon);
      if (!entry) return;

      const contentLen = getSubstantiveLength(t.konten || '', 5000);
      const isSubstantiveThread = contentLen >= SCORE_MIN_LENGTHS.THREAD;
      const validUpvotes = countValidExternalVotes(t.upvotes, entry.email);

      entry.threadsCount += 1;
      if (!isAnon) {
        entry.publicActivityCount += 1;
      }
      if (isSubstantiveThread) {
        entry.qualifyingThreadsCount += 1;
        entry.points += SCORE_WEIGHTS.THREAD;
      }
      entry.likesCount += validUpvotes;
      entry.points += validUpvotes * SCORE_WEIGHTS.UPVOTE;
    });
  }

  if (Array.isArray(comments)) {
    comments.forEach((c) => {
      if (!c || typeof c !== 'object') return;
      const isAnon = Boolean(c.is_anonymous);
      const entry = ensureAuthor(c.author_email, c.author_name, isAnon);
      if (!entry) return;

      const threadOwnerEmail = threadAuthorById.get(String(c.thread_id || '')) || '';
      const isOwnThread = Boolean(entry.email && threadOwnerEmail && entry.email === threadOwnerEmail);
      const contentLen = getSubstantiveLength(c.konten || '', 3000);
      const isSubstantiveReply = !isOwnThread && contentLen >= SCORE_MIN_LENGTHS.REPLY;

      const validAgrees = countValidExternalVotes(c.agrees, entry.email);
      const isSol = Boolean(c.is_solution) || solutionIds.has(String(c.id));

      entry.repliesCount += 1;
      if (!isAnon) {
        entry.publicActivityCount += 1;
      }
      if (isSubstantiveReply) {
        entry.qualifyingRepliesCount += 1;
        entry.points += SCORE_WEIGHTS.REPLY;
      }
      entry.likesCount += validAgrees;
      entry.points += validAgrees * SCORE_WEIGHTS.UPVOTE;
      if (isSol) {
        entry.solvedCount += 1;
        entry.points += SCORE_WEIGHTS.SOLUTION;
      }
    });
  }

  Object.values(scoreMap).forEach((entry) => {
    entry.tier = getContributorTier(entry.points);
  });

  const ranking = Object.values(scoreMap)
    .filter(
      (item) =>
        item.points > 0 &&
        item.publicActivityCount > 0 &&
        item.email !== MODERATOR_EMAIL
    )
    .sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      if (b.solvedCount !== a.solvedCount) return b.solvedCount - a.solvedCount;
      if (b.likesCount !== a.likesCount) return b.likesCount - a.likesCount;
      if (b.repliesCount !== a.repliesCount) return b.repliesCount - a.repliesCount;
      return a.name.localeCompare(b.name, 'id');
    })
    .map((item, idx) => {
      item.rank = idx + 1;
      return item;
    });

  return { scoreMap, ranking };
}

export function getUserContributorStats(identity, leaderboard = []) {
  if (!identity || !Array.isArray(leaderboard) || leaderboard.length === 0) return null;
  const targetEmail = normalizeEmail(identity.email || '');
  const targetNim = sanitizePlainText(String(identity.nim || ''), {
    maxLen: 30,
    preserveNewlines: false,
  }).toUpperCase();
  const targetName = sanitizePlainText(String(identity.nama || identity.name || ''), {
    maxLen: 120,
    preserveNewlines: false,
  }).toLowerCase();

  return (
    leaderboard.find((item) => {
      if (targetEmail && item.email && normalizeEmail(item.email) === targetEmail) return true;
      if (targetNim && item.nim && item.nim.toUpperCase() === targetNim) return true;
      if (targetName && item.name && item.name.toLowerCase() === targetName) return true;
      return false;
    }) || null
  );
}