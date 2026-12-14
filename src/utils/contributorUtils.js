import {
  normalizeEmail,
  sanitizeAvatarUrl,
  sanitizePlainText,
} from './portalUtils';

export { sanitizeAvatarUrl };

const MODERATOR_EMAIL = normalizeEmail(
  import.meta.env?.VITE_ADMIN_EMAIL || 'admin@sifp013.com'
);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const SCORE_WEIGHTS = {
  THREAD: 10,
  REPLY: 5,
  LIKE: 2,
  SOLUTION: 15,
};

export const CONTRIBUTOR_TIERS = [
  {
    id: 'legend',
    minScore: 150,
    label: 'Sepuh Forum',
    badgeClass:
      'bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/55 dark:bg-sky-400/20 dark:text-[#7DD3FC] dark:border-[#38BDF8]/50',
  },
  {
    id: 'active',
    minScore: 70,
    label: 'Suhu Materi',
    badgeClass: 'badge-info',
  },
  {
    id: 'helper',
    minScore: 25,
    label: 'Warga Aktif',
    badgeClass: 'badge-success',
  },
  {
    id: 'member',
    minScore: 0,
    label: 'Warga Kelas',
    badgeClass:
      'bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-subtle)]',
  },
];

export function calculateContributorScore({
  threadsCount = 0,
  repliesCount = 0,
  likesCount = 0,
  solvedCount = 0,
} = {}) {
  const t = Math.max(0, Math.min(1000, Number(threadsCount) || 0));
  const r = Math.max(0, Math.min(5000, Number(repliesCount) || 0));
  const l = Math.max(0, Math.min(10000, Number(likesCount) || 0));
  const s = Math.max(0, Math.min(1000, Number(solvedCount) || 0));

  return (
    t * SCORE_WEIGHTS.THREAD +
    r * SCORE_WEIGHTS.REPLY +
    l * SCORE_WEIGHTS.LIKE +
    s * SCORE_WEIGHTS.SOLUTION
  );
}

export function getContributorTier(score = 0) {
  const numericScore = Math.max(0, Number(score) || 0);
  for (const tier of CONTRIBUTOR_TIERS) {
    if (numericScore >= tier.minScore) {
      return tier;
    }
  }
  return CONTRIBUTOR_TIERS[CONTRIBUTOR_TIERS.length - 1];
}

function resolveAuthorKey(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return '';
  const nim = sanitizePlainText(String(record.author_nim || record.nim || ''), {
    maxLen: 30,
  }).toUpperCase();
  if (nim) return `nim:${nim}`;

  const uid = sanitizePlainText(
    String(record.author_id || record.userId || record.user_id || ''),
    { maxLen: 80 }
  );
  if (uid) return `uid:${uid}`;

  const name = sanitizePlainText(
    String(record.author_name || record.nama_penulis || record.nama || ''),
    { maxLen: 120 }
  ).toLowerCase();
  if (name && name !== 'mahasiswa' && name !== 'anonim') return `name:${name}`;

  return '';
}

// Bangun peringkat kontributor tanpa menyimpan PII sensitif (UU PDP)
export function buildContributorLeaderboard(threads = [], replies = [], { limit = 10 } = {}) {
  const map = new Map();

  const ensureEntry = (record, key) => {
    if (!map.has(key)) {
      map.set(key, {
        key,
        name:
          sanitizePlainText(
            String(record.author_name || record.nama_penulis || record.nama || 'Mahasiswa'),
            { maxLen: 120 }
          ) || 'Mahasiswa',
        nim: sanitizePlainText(String(record.author_nim || record.nim || ''), { maxLen: 30 }),
        avatarUrl: sanitizeAvatarUrl(record.author_avatar || record.avatar_url || ''),
        threadsCount: 0,
        repliesCount: 0,
        likesCount: 0,
        solvedCount: 0,
        score: 0,
        rank: 0,
        tier: CONTRIBUTOR_TIERS[CONTRIBUTOR_TIERS.length - 1],
      });
    } else {
      const existing = map.get(key);
      if (!existing.avatarUrl && (record.author_avatar || record.avatar_url)) {
        existing.avatarUrl = sanitizeAvatarUrl(record.author_avatar || record.avatar_url);
      }
      if (!existing.nim && (record.author_nim || record.nim)) {
        existing.nim = sanitizePlainText(String(record.author_nim || record.nim), { maxLen: 30 });
      }
    }
    return map.get(key);
  };

  if (Array.isArray(threads)) {
    threads.forEach((th) => {
      const key = resolveAuthorKey(th);
      if (!key) return;
      const entry = ensureEntry(th, key);
      entry.threadsCount += 1;
      const likes = Array.isArray(th.upvotes)
        ? th.upvotes.length
        : Array.isArray(th.liked_by)
        ? th.liked_by.length
        : Math.max(0, Number(th.likes_count ?? th.likes) || 0);
      entry.likesCount += likes;
    });
  }

  if (Array.isArray(replies)) {
    replies.forEach((rep) => {
      const key = resolveAuthorKey(rep);
      if (!key) return;
      const entry = ensureEntry(rep, key);
      entry.repliesCount += 1;
      if (rep.is_solution || rep.is_accepted) {
        entry.solvedCount += 1;
      }
      const likes = Array.isArray(rep.agrees)
        ? rep.agrees.length
        : Array.isArray(rep.liked_by)
        ? rep.liked_by.length
        : Math.max(0, Number(rep.likes_count ?? rep.likes) || 0);
      entry.likesCount += likes;
    });
  }

  const ranked = Array.from(map.values())
    .map((item) => {
      const score = calculateContributorScore(item);
      return {
        ...item,
        score,
        tier: getContributorTier(score),
      };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.solvedCount !== a.solvedCount) return b.solvedCount - a.solvedCount;
      if (b.repliesCount !== a.repliesCount) return b.repliesCount - a.repliesCount;
      return a.name.localeCompare(b.name, 'id');
    });

  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 10));
  return ranked.slice(0, safeLimit).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
}

export function buildContributorMap(threads = [], comments = [], mahasiswaMap = {}) {
  const scoreMap = {};
  const solutionIds = new Set();

  if (Array.isArray(threads)) {
    threads.forEach((t) => {
      if (t?.solution_comment_id) solutionIds.add(String(t.solution_comment_id));
    });
  }

  const safeMhsMap =
    mahasiswaMap && typeof mahasiswaMap === 'object' && !Array.isArray(mahasiswaMap)
      ? mahasiswaMap
      : {};

  const ensureAuthor = (email, fallbackName) => {
    const cleanEmail = normalizeEmail(email);
    const cleanFallback = sanitizePlainText(String(fallbackName || ''), { maxLen: 120 });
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
          { maxLen: 120 }
        ) || 'Anggota Kelas';

      scoreMap[key] = {
        key,
        email: cleanEmail,
        name: displayName,
        avatarUrl: sanitizeAvatarUrl(mhs?.avatar_url || ''),
        points: 0,
        threadsCount: 0,
        repliesCount: 0,
        likesCount: 0,
        solvedCount: 0,
      };
    }
    return scoreMap[key];
  };

  if (Array.isArray(threads)) {
    threads.forEach((t) => {
      const entry = ensureAuthor(t?.author_email, t?.author_name);
      if (!entry) return;
      const upvotes = Array.isArray(t?.upvotes) ? t.upvotes.length : 0;
      entry.threadsCount += 1;
      entry.likesCount += upvotes;
      entry.points += 15 + upvotes * 2;
    });
  }

  if (Array.isArray(comments)) {
    comments.forEach((c) => {
      const entry = ensureAuthor(c?.author_email, c?.author_name);
      if (!entry) return;
      const agrees = Array.isArray(c?.agrees) ? c.agrees.length : 0;
      const isSol = Boolean(c?.is_solution) || solutionIds.has(String(c?.id));
      entry.repliesCount += 1;
      entry.likesCount += agrees;
      if (isSol) entry.solvedCount += 1;
      entry.points += 5 + agrees * 2 + (isSol ? 10 : 0);
    });
  }

  const ranking = Object.values(scoreMap)
    .filter((item) => item.points > 0 && item.email !== MODERATOR_EMAIL)
    .sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      if (b.solvedCount !== a.solvedCount) return b.solvedCount - a.solvedCount;
      if (b.repliesCount !== a.repliesCount) return b.repliesCount - a.repliesCount;
      return a.name.localeCompare(b.name, 'id');
    });

  return { scoreMap, ranking };
}

export function getUserContributorStats(identity, leaderboard = []) {
  if (!identity || !Array.isArray(leaderboard) || leaderboard.length === 0) return null;
  const targetEmail = normalizeEmail(identity.email || '');
  const targetNim = sanitizePlainText(String(identity.nim || ''), { maxLen: 30 }).toUpperCase();
  const targetName = sanitizePlainText(String(identity.nama || identity.name || ''), {
    maxLen: 120,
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