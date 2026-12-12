import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  normalizeEmail,
  onPortalEvent,
  readStorageJson,
  removeStorageKey,
  sanitizePlainText,
  verifyAuthorizedAdmin,
  writeStorageJson,
} from '../utils/portalUtils';
import {
  BarChart3,
  Check,
  CheckCircle2,
  Lock,
  LogIn,
  Plus,
  RefreshCw,
  Trash2,
  Unlock,
  Users,
  X,
} from 'lucide-react';

const POLLING_CACHE_KEY = 'sifp013_polling_cache_v3';
const LEGACY_POLLING_CACHE_KEY = 'sifp013_polling_cache_v2';
const POLLING_EVENT_NAME = PORTAL_EVENTS.POLLING_UPDATED || 'sifp013-polling-updated';
const POLLS_SELECT_COLUMNS = 'id, pertanyaan, opsi, is_active, created_by, created_at';
const VOTES_SELECT_COLUMNS = 'poll_id, user_id, opsi_id';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseValidDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function normalizePollOptions(rawOptions) {
  if (!Array.isArray(rawOptions)) return [];
  const seen = new Set();
  const result = [];

  rawOptions.forEach((opt, idx) => {
    let id = '';
    let label = '';

    if (typeof opt === 'string') {
      id = `opt_${idx + 1}`;
      label = sanitizePlainText(opt, { maxLen: 100 });
    } else if (opt && typeof opt === 'object' && !Array.isArray(opt)) {
      const rawId = String(opt.id ?? `opt_${idx + 1}`).trim();
      id = rawId && !FORBIDDEN_KEYS.has(rawId) ? rawId : `opt_${idx + 1}`;
      label = sanitizePlainText(opt.label || opt.teks || opt.text || '', { maxLen: 100 });
    }

    if (!label || seen.has(id)) return;
    seen.add(id);
    result.push({ id, label });
  });

  return result;
}

function normalizePollRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const rawId = row.id ?? row.poll_id;
  if (rawId === null || rawId === undefined) return null;

  const id = String(rawId).trim();
  if (!id || FORBIDDEN_KEYS.has(id)) return null;

  const options = normalizePollOptions(row.opsi || row.options || []);
  if (options.length < 2) return null;

  const createdDate = parseValidDate(row.created_at);
  const isActive =
    typeof row.is_active === 'boolean'
      ? row.is_active
      : row.is_closed !== undefined
      ? !row.is_closed
      : true;

  return {
    id,
    pertanyaan: sanitizePlainText(row.pertanyaan || row.judul || 'Polling Kelas', {
      maxLen: 220,
    }),
    options,
    is_active: isActive,
    created_by: sanitizePlainText(row.created_by || '', { maxLen: 120 }),
    created_at: createdDate ? createdDate.toISOString() : '',
  };
}

function normalizeVotesList(rawVotes) {
  if (!Array.isArray(rawVotes)) return [];
  const dedup = new Map();

  rawVotes.forEach((v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return;
    const pollId = String(v.poll_id ?? '').trim();
    const userId = String(v.user_id ?? '').trim();
    const opsiId = String(v.opsi_id ?? v.option_id ?? '').trim();

    if (
      !pollId ||
      !userId ||
      !opsiId ||
      FORBIDDEN_KEYS.has(pollId) ||
      FORBIDDEN_KEYS.has(userId) ||
      FORBIDDEN_KEYS.has(opsiId)
    ) {
      return;
    }

    dedup.set(`${pollId}::${userId}`, {
      poll_id: pollId,
      user_id: userId,
      opsi_id: opsiId,
    });
  });

  return Array.from(dedup.values());
}

function readPollingCache() {
  removeStorageKey(LEGACY_POLLING_CACHE_KEY);
  const raw = readStorageJson(POLLING_CACHE_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    polls: Array.isArray(raw.polls) ? raw.polls.map(normalizePollRow).filter(Boolean) : [],
    votes: normalizeVotesList(raw.votes),
  };
}

function writePollingCache(polls, votes) {
  writeStorageJson(POLLING_CACHE_KEY, {
    polls: (Array.isArray(polls) ? polls : []).map(normalizePollRow).filter(Boolean),
    votes: normalizeVotesList(votes),
  });
}

export default function PollingWidget({
  user: propUser = null,
  userId: propUserId = null,
  userEmail: propUserEmail = null,
  isAdmin: propIsAdmin,
  showAlert: propShowAlert = null,
  setActiveTab = null,
}) {
  const portalCtx = usePortalData();
  const rawUserId = propUserId || propUser?.id || '';
  const activeUserId =
    rawUserId && UUID_PATTERN.test(String(rawUserId).trim())
      ? String(rawUserId).trim()
      : '';
  const activeUserEmail = normalizeEmail(
    propUserEmail || propUser?.email || portalCtx?.userEmail || ''
  );
  const isAdmin = Boolean(propIsAdmin ?? false);
  const showAlert = propShowAlert || portalCtx?.showAlert || null;

  const initialCache = useMemo(() => readPollingCache(), []);
  const [polls, setPolls] = useState(() => initialCache?.polls || []);
  const [votes, setVotes] = useState(() => initialCache?.votes || []);
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);
  const [refreshing, setRefreshing] = useState(false);

  // State form admin
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newQuestion, setNewQuestion] = useState('');
  const [newOptions, setNewOptions] = useState(['', '']);
  const [submittingPoll, setSubmittingPoll] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState('');

  const isMountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const lastFetchRef = useRef(0);
  const votingLockRef = useRef(new Set());
  const actionLockRef = useRef(false);
  const deleteResetTimerRef = useRef(null);
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (deleteResetTimerRef.current) window.clearTimeout(deleteResetTimerRef.current);
    };
  }, []);

  const fetchPollingData = useCallback(async (isManual = false) => {
    if (!isSupabaseConfigured) {
      if (isMountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
      return;
    }

    if (isManual) {
      if (!refreshRateLimiterRef.current.tryAcquire()) return;
      setRefreshing(true);
    }

    const seq = ++fetchSeqRef.current;
    lastFetchRef.current = Date.now();

    try {
      const [pollsRes, votesRes] = await Promise.all([
        supabase
          .from('kelas_polls')
          .select(POLLS_SELECT_COLUMNS)
          .order('created_at', { ascending: false })
          .limit(10),
        supabase.from('kelas_poll_votes').select(VOTES_SELECT_COLUMNS),
      ]);

      if (!isMountedRef.current || seq !== fetchSeqRef.current) return;

      const nextPolls =
        !pollsRes.error && Array.isArray(pollsRes.data)
          ? pollsRes.data.map(normalizePollRow).filter(Boolean)
          : null;
      const nextVotes =
        !votesRes.error && Array.isArray(votesRes.data)
          ? normalizeVotesList(votesRes.data)
          : null;

      if (nextPolls !== null) setPolls(nextPolls);
      if (nextVotes !== null) setVotes(nextVotes);

      if (nextPolls !== null && nextVotes !== null) {
        writePollingCache(nextPolls, nextVotes);
      }
    } catch {
      // Pertahankan cache terakhir saat koneksi bermasalah
    } finally {
      if (isMountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchPollingData(false);

    const debouncedFetch = createDebouncedFn(() => {
      fetchPollingData(false);
    }, 300);

    const setupChannel = () => {
      if (!isSupabaseConfigured) return null;
      return supabase
        .channel(`public-polling-${Date.now()}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'kelas_polls' },
          debouncedFetch
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'kelas_poll_votes' },
          debouncedFetch
        )
        .subscribe();
    };

    let channel = setupChannel();
    const unsubEvent = onPortalEvent(POLLING_EVENT_NAME, debouncedFetch);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 15000) {
        fetchPollingData(false);
        if (channel) {
          supabase.removeChannel(channel);
          channel = setupChannel();
        }
      }
    };

    const handleStorageSync = (e) => {
      if (e.key === POLLING_CACHE_KEY) {
        const synced = readPollingCache();
        if (synced && isMountedRef.current) {
          setPolls(synced.polls);
          setVotes(synced.votes);
        }
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      debouncedFetch.cancel();
      unsubEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [fetchPollingData]);

  const handleVote = async (poll, optionId) => {
    if (!poll?.id || !optionId || FORBIDDEN_KEYS.has(poll.id) || FORBIDDEN_KEYS.has(optionId)) {
      return;
    }

    if (!activeUserId) {
      showAlert?.('Masuk akun untuk memilih.', 'info');
      return;
    }

    if (!poll.is_active) {
      showAlert?.('Polling sudah ditutup.', 'info');
      return;
    }

    if (!isSupabaseConfigured || votingLockRef.current.has(poll.id)) return;
    votingLockRef.current.add(poll.id);

    const prevVotes = votes;
    const filteredVotes = votes.filter(
      (v) => !(v.poll_id === poll.id && v.user_id === activeUserId)
    );
    const optimisticVotes = [
      ...filteredVotes,
      { poll_id: poll.id, user_id: activeUserId, opsi_id: optionId },
    ];

    setVotes(optimisticVotes);
    writePollingCache(polls, optimisticVotes);

    try {
      const { data: sessionRes } = await supabase.auth.getSession();
      const sessionUid = sessionRes?.session?.user?.id;
      if (!sessionUid || sessionUid !== activeUserId) {
        if (isMountedRef.current) {
          setVotes(prevVotes);
          writePollingCache(polls, prevVotes);
        }
        showAlert?.('Sesi berakhir. Masuk ulang.', 'error');
        return;
      }

      const { error } = await supabase.from('kelas_poll_votes').upsert(
        {
          poll_id: poll.id,
          user_id: activeUserId,
          opsi_id: optionId,
        },
        { onConflict: 'poll_id,user_id' }
      );

      if (error) {
        if (isMountedRef.current) {
          setVotes(prevVotes);
          writePollingCache(polls, prevVotes);
        }
        showAlert?.('Gagal menyimpan pilihan suara.', 'error');
      } else {
        emitPortalEvent(POLLING_EVENT_NAME, { pollId: poll.id });
      }
    } catch {
      if (isMountedRef.current) {
        setVotes(prevVotes);
        writePollingCache(polls, prevVotes);
      }
      showAlert?.('Gagal menyimpan pilihan suara.', 'error');
    } finally {
      votingLockRef.current.delete(poll.id);
    }
  };

  const handleAddOptionField = () => {
    if (newOptions.length >= 8) return;
    setNewOptions((prev) => [...prev, '']);
  };

  const handleRemoveOptionField = (index) => {
    if (newOptions.length <= 2) return;
    setNewOptions((prev) => prev.filter((_, i) => i !== index));
  };

  const handleCreatePoll = async (e) => {
    e.preventDefault();
    if (submittingPoll || actionLockRef.current || !isSupabaseConfigured) return;

    const cleanQuestion = sanitizePlainText(newQuestion, { maxLen: 220 });
    const cleanedOpts = [];
    const seenLabels = new Set();

    newOptions.forEach((rawOpt, idx) => {
      const lbl = sanitizePlainText(rawOpt, { maxLen: 100 });
      const key = lbl.toLowerCase();
      if (lbl && !seenLabels.has(key)) {
        seenLabels.add(key);
        cleanedOpts.push({ id: `opt_${idx + 1}`, label: lbl });
      }
    });

    if (!cleanQuestion) {
      showAlert?.('Pertanyaan polling wajib diisi.', 'error');
      return;
    }
    if (cleanedOpts.length < 2) {
      showAlert?.('Minimal 2 opsi berbeda.', 'error');
      return;
    }

    actionLockRef.current = true;
    setSubmittingPoll(true);
    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { error } = await supabase.from('kelas_polls').insert({
        pertanyaan: cleanQuestion,
        opsi: cleanedOpts,
        is_active: true,
        created_by: authCheck.email || activeUserEmail || activeUserId || null,
      });

      if (!isMountedRef.current) return;

      if (error) {
        showAlert?.('Gagal membuat polling.', 'error');
        return;
      }

      setNewQuestion('');
      setNewOptions(['', '']);
      setShowCreateForm(false);
      showAlert?.('Polling dipublikasikan.', 'sukses');
      fetchPollingData(false);
      emitPortalEvent(POLLING_EVENT_NAME);
    } catch {
      if (isMountedRef.current) showAlert?.('Gagal membuat polling.', 'error');
    } finally {
      actionLockRef.current = false;
      if (isMountedRef.current) setSubmittingPoll(false);
    }
  };

  const handleTogglePollStatus = async (poll) => {
    if (actionLockRef.current || !isSupabaseConfigured) return;
    actionLockRef.current = true;

    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { error } = await supabase
        .from('kelas_polls')
        .update({ is_active: !poll.is_active })
        .eq('id', poll.id);

      if (error) {
        showAlert?.('Gagal mengubah status polling.', 'error');
        return;
      }

      fetchPollingData(false);
      emitPortalEvent(POLLING_EVENT_NAME, { pollId: poll.id });
    } catch {
      showAlert?.('Gagal mengubah status polling.', 'error');
    } finally {
      actionLockRef.current = false;
    }
  };

  const handleDeletePoll = async (pollId) => {
    if (confirmDeleteId !== pollId) {
      setConfirmDeleteId(pollId);
      if (deleteResetTimerRef.current) window.clearTimeout(deleteResetTimerRef.current);
      deleteResetTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setConfirmDeleteId('');
      }, 3500);
      return;
    }

    if (actionLockRef.current || !isSupabaseConfigured) return;
    actionLockRef.current = true;
    setConfirmDeleteId('');

    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin tidak terverifikasi.', 'error');
        return;
      }

      const { error } = await supabase.from('kelas_polls').delete().eq('id', pollId);
      if (error) {
        showAlert?.('Gagal menghapus polling.', 'error');
        return;
      }

      showAlert?.('Polling dihapus.', 'sukses');
      fetchPollingData(false);
      emitPortalEvent(POLLING_EVENT_NAME, { pollId });
    } catch {
      showAlert?.('Gagal menghapus polling.', 'error');
    } finally {
      actionLockRef.current = false;
    }
  };

  const voteStatsByPoll = useMemo(() => {
    const map = new Map();
    polls.forEach((p) => {
      const counts = {};
      p.options.forEach((o) => {
        counts[o.id] = 0;
      });
      map.set(p.id, { total: 0, counts, userChoice: '' });
    });

    votes.forEach((v) => {
      const entry = map.get(v.poll_id);
      if (!entry) return;
      if (Object.prototype.hasOwnProperty.call(entry.counts, v.opsi_id)) {
        entry.counts[v.opsi_id] += 1;
        entry.total += 1;
        if (activeUserId && v.user_id === activeUserId) {
          entry.userChoice = v.opsi_id;
        }
      }
    });

    return map;
  }, [polls, votes, activeUserId]);

  if (!loading && polls.length === 0 && !isAdmin) {
    return (
      <section className="card-elevated rounded-2xl p-5 border border-[#E2DFD7] bg-white space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-[#EFECE6] text-[#181C24] border border-[#E2DFD7]">
              <BarChart3 className="w-4 h-4 text-[#C28B34]" />
            </div>
            <h3 className="text-base font-extrabold text-[#181C24]">Polling Kelas</h3>
          </div>
          <button
            type="button"
            onClick={() => fetchPollingData(true)}
            disabled={refreshing}
            aria-label="Muat ulang polling"
            className="p-1.5 rounded-full bg-[#EFECE6] hover:bg-[#E2DFD7] text-[#181C24] border border-[#E2DFD7] transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <div className="p-5 rounded-xl bg-[#EFECE6]/60 border border-dashed border-[#CFCBC0] text-center">
          <p className="text-xs font-bold text-[#4A505C]">Belum ada polling aktif.</p>
        </div>
      </section>
    );
  }

  return (
    <section className="card-elevated rounded-2xl p-5 border border-[#E2DFD7] bg-white space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-[#EFECE6] text-[#181C24] border border-[#E2DFD7]">
            <BarChart3 className="w-4 h-4 text-[#C28B34]" />
          </div>
          <h3 className="text-base font-extrabold text-[#181C24]">Polling Kelas</h3>
        </div>

        <div className="flex items-center gap-1.5">
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowCreateForm((prev) => !prev)}
              className="px-3 py-1.5 rounded-full text-xs font-bold bg-[#181C24] hover:bg-[#2B313E] text-white inline-flex items-center gap-1 transition cursor-pointer"
            >
              {showCreateForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{showCreateForm ? 'Batal' : 'Buat'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => fetchPollingData(true)}
            disabled={refreshing}
            aria-label="Muat ulang polling"
            className="p-1.5 rounded-full bg-[#EFECE6] hover:bg-[#E2DFD7] text-[#181C24] border border-[#E2DFD7] transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Form Pembuatan Polling Admin */}
      {isAdmin && showCreateForm && (
        <form
          onSubmit={handleCreatePoll}
          className="p-4 rounded-xl bg-[#EFECE6]/70 border border-[#E2DFD7] space-y-3"
        >
          <input
            type="text"
            maxLength={220}
            value={newQuestion}
            onChange={(e) => setNewQuestion(e.target.value)}
            placeholder="Pertanyaan polling..."
            aria-label="Pertanyaan polling"
            className="w-full px-3.5 py-2 bg-white border border-[#CFCBC0] rounded-xl text-xs sm:text-sm font-semibold text-[#181C24] focus:outline-none focus:border-[#C28B34]"
          />

          <div className="space-y-2">
            {newOptions.map((opt, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input
                  type="text"
                  maxLength={100}
                  value={opt}
                  onChange={(e) =>
                    setNewOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                  }
                  placeholder={`Opsi ${idx + 1}`}
                  aria-label={`Opsi ${idx + 1}`}
                  className="flex-1 px-3 py-1.5 bg-white border border-[#CFCBC0] rounded-lg text-xs text-[#181C24] focus:outline-none focus:border-[#C28B34]"
                />
                {newOptions.length > 2 && (
                  <button
                    type="button"
                    onClick={() => handleRemoveOptionField(idx)}
                    aria-label={`Hapus opsi ${idx + 1}`}
                    className="p-1.5 rounded-lg text-[#767C89] hover:text-red-600 hover:bg-red-50 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            {newOptions.length < 8 ? (
              <button
                type="button"
                onClick={handleAddOptionField}
                className="px-2.5 py-1 rounded-lg bg-white border border-[#CFCBC0] text-xs font-bold text-[#181C24] hover:bg-[#FDF8EE] cursor-pointer"
              >
                + Opsi
              </button>
            ) : (
              <span className="text-[11px] font-semibold text-[#767C89]">Maks. 8 opsi</span>
            )}

            <button
              type="submit"
              disabled={submittingPoll}
              className="px-4 py-1.5 rounded-xl bg-[#181C24] hover:bg-[#2B313E] text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
            >
              {submittingPoll ? 'Menyimpan...' : 'Publikasikan'}
            </button>
          </div>
        </form>
      )}

      {/* Daftar Polling */}
      {loading ? (
        <div className="space-y-3 animate-pulse" aria-hidden="true">
          <div className="h-28 rounded-xl bg-[#EFECE6]/70 border border-[#E2DFD7]" />
        </div>
      ) : polls.length === 0 ? (
        <div className="p-6 rounded-xl bg-[#EFECE6]/60 border border-dashed border-[#CFCBC0] text-center">
          <p className="text-xs font-bold text-[#4A505C]">Belum ada polling aktif.</p>
        </div>
      ) : (
        <div className="space-y-3.5">
          {polls.slice(0, 3).map((poll) => {
            const stat = voteStatsByPoll.get(poll.id) || { total: 0, counts: {}, userChoice: '' };
            const closed = !poll.is_active;

            return (
              <article
                key={poll.id}
                className="p-4 rounded-xl bg-[#EFECE6]/45 border border-[#E2DFD7] space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <h4 className="font-extrabold text-sm text-[#181C24] leading-snug">
                    {poll.pertanyaan}
                  </h4>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${
                        closed
                          ? 'bg-red-50 text-red-700 border-red-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      }`}
                    >
                      {closed ? 'Ditutup' : 'Aktif'}
                    </span>

                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleTogglePollStatus(poll)}
                          aria-label={closed ? 'Buka kembali polling' : 'Tutup polling'}
                          title={closed ? 'Buka polling' : 'Tutup polling'}
                          className="p-1 rounded-lg bg-white border border-[#E2DFD7] text-[#4A505C] hover:text-[#181C24] cursor-pointer"
                        >
                          {closed ? (
                            <Unlock className="w-3 h-3" />
                          ) : (
                            <Lock className="w-3 h-3" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDeletePoll(poll.id)}
                          aria-label="Hapus polling"
                          className={`px-1.5 py-1 rounded-lg border text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer ${
                            confirmDeleteId === poll.id
                              ? 'bg-red-600 text-white border-red-600'
                              : 'bg-white border-[#E2DFD7] text-red-600 hover:bg-red-50'
                          }`}
                        >
                          <Trash2 className="w-3 h-3" />
                          {confirmDeleteId === poll.id && <span>Hapus?</span>}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="space-y-2">
                  {poll.options.map((opt) => {
                    const count = stat.counts[opt.id] || 0;
                    const pct = stat.total > 0 ? Math.round((count / stat.total) * 100) : 0;
                    const selected = stat.userChoice === opt.id;

                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={closed}
                        aria-pressed={selected}
                        onClick={() => handleVote(poll, opt.id)}
                        className={`w-full text-left relative overflow-hidden rounded-xl border px-3.5 py-2.5 transition ${
                          closed ? 'cursor-default' : 'cursor-pointer hover:border-[#C28B34]'
                        } ${
                          selected
                            ? 'bg-white border-[#C28B34] ring-1 ring-[#C28B34]/30'
                            : 'bg-white border-[#E2DFD7]'
                        }`}
                      >
                        <div
                          className={`absolute inset-y-0 left-0 transition-all duration-300 ${
                            selected ? 'bg-[#FDF8EE]' : 'bg-[#EFECE6]/70'
                          }`}
                          style={{ width: `${pct}%` }}
                        />

                        <div className="relative flex items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-[#181C24] inline-flex items-center gap-1.5">
                            {selected ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-[#C28B34] shrink-0" />
                            ) : (
                              <Check className="w-3.5 h-3.5 text-transparent shrink-0" />
                            )}
                            <span>{opt.label}</span>
                          </span>

                          <span className="font-extrabold text-[#4A505C] shrink-0 tabular-nums">
                            {pct}% ({count})
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between text-[11px] text-[#767C89] pt-0.5">
                  <span className="inline-flex items-center gap-1 font-semibold tabular-nums">
                    <Users className="w-3 h-3" />
                    <span>{stat.total} suara</span>
                  </span>

                  {!activeUserId && !closed && typeof setActiveTab === 'function' && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('login')}
                      className="inline-flex items-center gap-1 font-bold text-[#8A5E1B] hover:text-[#181C24] cursor-pointer"
                    >
                      <LogIn className="w-3 h-3" />
                      <span>Masuk untuk pilih</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}