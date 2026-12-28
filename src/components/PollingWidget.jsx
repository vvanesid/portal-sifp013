import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { usePortalData } from '../context/PortalContext';
import {
  PORTAL_EVENTS,
  createActionRateLimiter,
  createDebouncedFn,
  emitPortalEvent,
  mapSupabaseError,
  normalizeEmail,
  onPortalEvent,
  readSecureStorageJson,
  removeStorageKey,
  sanitizePlainText,
  triggerHaptic,
  verifyAuthorizedAdmin,
  withTransientRetry,
  writeSecureStorageJson,
} from '../utils/portalUtils';
import {
  BarChart3,
  Check,
  CheckCircle2,
  Loader2,
  Lock,
  LogIn,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Unlock,
  Users,
  WifiOff,
  X,
} from 'lucide-react';

const POLLING_CACHE_KEY = 'sifp013_polling_cache_v3';
const LEGACY_POLLING_CACHE_KEY = 'sifp013_polling_cache_v2';
const POLLING_EVENT_NAME = PORTAL_EVENTS.POLLING_UPDATED || 'sifp013-polling-updated';
const POLLS_SELECT_COLUMNS = 'id, pertanyaan, opsi, is_active, created_by, created_at';
const VOTES_SELECT_COLUMNS = 'poll_id, user_id, opsi_id';

const STRICT_MODE_JOIN_DELAY_MS = 60;
const LOCAL_MUTATION_ECHO_MS = 4000;
const HIGHLIGHT_DURATION_MS = 4500;
const HEAD_CHECK_INTERVAL_MS = 8000;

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

function normalizeVoteRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const pollId = String(row.poll_id ?? '').trim();
  const userId = String(row.user_id ?? '').trim();
  const opsiId = String(row.opsi_id ?? row.option_id ?? '').trim();

  if (
    !pollId ||
    !userId ||
    !opsiId ||
    FORBIDDEN_KEYS.has(pollId) ||
    FORBIDDEN_KEYS.has(userId) ||
    FORBIDDEN_KEYS.has(opsiId)
  ) {
    return null;
  }

  return {
    poll_id: pollId,
    user_id: userId,
    opsi_id: opsiId,
  };
}

function normalizeVotesList(rawVotes) {
  if (!Array.isArray(rawVotes)) return [];
  const dedup = new Map();

  rawVotes.forEach((v) => {
    const clean = normalizeVoteRow(v);
    if (!clean) return;
    dedup.set(`${clean.poll_id}::${clean.user_id}`, clean);
  });

  return Array.from(dedup.values());
}

function mergePollIntoList(prevList, incomingRow) {
  const clean = normalizePollRow(incomingRow);
  if (!clean) return prevList;
  const withoutOld = prevList.filter((p) => p.id !== clean.id);
  return [clean, ...withoutOld]
    .sort((a, b) => {
      const aTime = parseValidDate(a.created_at)?.getTime() || 0;
      const bTime = parseValidDate(b.created_at)?.getTime() || 0;
      return bTime - aTime;
    })
    .slice(0, 10);
}

function mergeVoteIntoList(prevVotes, incomingVote) {
  const clean = normalizeVoteRow(incomingVote);
  if (!clean) return prevVotes;
  const filtered = prevVotes.filter(
    (v) => !(v.poll_id === clean.poll_id && v.user_id === clean.user_id)
  );
  return [...filtered, clean];
}

function buildPollingSignature(pollsList, votesList) {
  const pollSig = (Array.isArray(pollsList) ? pollsList : [])
    .slice(0, 10)
    .map((p) => `${p.id}:${p.is_active ? 1 : 0}:${p.pertanyaan}`)
    .join('|');
  const voteCounts = new Map();
  (Array.isArray(votesList) ? votesList : []).forEach((v) => {
    const k = `${v.poll_id}:${v.opsi_id}`;
    voteCounts.set(k, (voteCounts.get(k) || 0) + 1);
  });
  const voteSig = Array.from(voteCounts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, c]) => `${k}=${c}`)
    .join(',');
  return `${pollSig}##${voteSig}`;
}

function readPollingCache() {
  removeStorageKey(LEGACY_POLLING_CACHE_KEY);
  const raw = readSecureStorageJson(POLLING_CACHE_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    polls: Array.isArray(raw.polls) ? raw.polls.map(normalizePollRow).filter(Boolean) : [],
    votes: normalizeVotesList(raw.votes),
  };
}

function writePollingCache(polls, votes) {
  writeSecureStorageJson(POLLING_CACHE_KEY, {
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
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [polls, setPolls] = useState(() => initialCache?.polls || []);
  const [votes, setVotes] = useState(() => initialCache?.votes || []);
  const [loading, setLoading] = useState(() => !initialCache && isSupabaseConfigured);
  const [refreshing, setRefreshing] = useState(false);
  const [realtimeStatus, setRealtimeStatus] = useState(() =>
    isSupabaseConfigured ? 'connecting' : 'offline'
  );
  const [highlightedPollId, setHighlightedPollId] = useState('');
  const [votingPollId, setVotingPollId] = useState('');
  const [togglingPollId, setTogglingPollId] = useState('');
  const [deletingPollId, setDeletingPollId] = useState('');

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
  const headCheckInflightRef = useRef(false);
  const realtimeStatusRef = useRef(realtimeStatus);
  const deleteResetTimerRef = useRef(null);
  const highlightTimerRef = useRef(null);
  const recentLocalMutationsRef = useRef(new Map());
  const refreshRateLimiterRef = useRef(createActionRateLimiter(1200));

  const stateRef = useRef({ polls, votes });
  useEffect(() => {
    stateRef.current = { polls, votes };
  }, [polls, votes]);

  useEffect(() => {
    realtimeStatusRef.current = realtimeStatus;
  }, [realtimeStatus]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (deleteResetTimerRef.current) window.clearTimeout(deleteResetTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Pantau status online/offline agar mutasi nonaktif saat offline tanpa menghapus input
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

  const markLocalMutation = useCallback((key) => {
    if (!key) return;
    const now = Date.now();
    recentLocalMutationsRef.current.set(String(key), now);
    recentLocalMutationsRef.current.forEach((ts, k) => {
      if (now - ts > LOCAL_MUTATION_ECHO_MS * 2) {
        recentLocalMutationsRef.current.delete(k);
      }
    });
  }, []);

  const isRecentLocalMutation = useCallback((key) => {
    if (!key) return false;
    const ts = recentLocalMutationsRef.current.get(String(key));
    return Boolean(ts && Date.now() - ts < LOCAL_MUTATION_ECHO_MS);
  }, []);

  const triggerPollHighlight = useCallback((pollId) => {
    if (!pollId) return;
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    setHighlightedPollId(String(pollId));
    highlightTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) setHighlightedPollId('');
    }, HIGHLIGHT_DURATION_MS);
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
        withTransientRetry(() =>
          supabase
            .from('kelas_polls')
            .select(POLLS_SELECT_COLUMNS)
            .order('created_at', { ascending: false })
            .limit(10)
        ),
        withTransientRetry(() =>
          supabase.from('kelas_poll_votes').select(VOTES_SELECT_COLUMNS)
        ),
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

  // Realtime Subscription dengan StrictMode 60ms guard & incremental payload merge
  useEffect(() => {
    fetchPollingData(false);

    const debouncedFetch = createDebouncedFn(() => {
      fetchPollingData(false);
    }, 300);

    let cancelled = false;
    let channel = null;

    const setupChannel = () => {
      if (!isSupabaseConfigured || cancelled || !isMountedRef.current) return null;
      const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setRealtimeStatus('connecting');

      return supabase
        .channel(`live-polling-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'kelas_polls' },
          (payload) => {
            if (cancelled || !isMountedRef.current) return;
            const eventType = String(payload?.eventType || '').toUpperCase();

            if (eventType === 'DELETE') {
              const deletedId = String(payload?.old?.id || '').trim();
              if (!deletedId) {
                debouncedFetch();
                return;
              }
              setPolls((prev) => {
                const next = prev.filter((p) => p.id !== deletedId);
                writePollingCache(next, stateRef.current.votes);
                return next;
              });
              setVotes((prev) => prev.filter((v) => v.poll_id !== deletedId));
              return;
            }

            const incoming = normalizePollRow(payload?.new);
            if (!incoming) {
              debouncedFetch();
              return;
            }

            setPolls((prev) => {
              const next = mergePollIntoList(prev, incoming);
              writePollingCache(next, stateRef.current.votes);
              return next;
            });

            if (!isRecentLocalMutation(`poll:${incoming.id}`)) {
              triggerPollHighlight(incoming.id);
            }
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'kelas_poll_votes' },
          (payload) => {
            if (cancelled || !isMountedRef.current) return;
            const eventType = String(payload?.eventType || '').toUpperCase();

            if (eventType === 'DELETE') {
              const oldPollId = String(payload?.old?.poll_id || '').trim();
              const oldUserId = String(payload?.old?.user_id || '').trim();
              if (oldPollId && oldUserId) {
                setVotes((prev) => {
                  const next = prev.filter(
                    (v) => !(v.poll_id === oldPollId && v.user_id === oldUserId)
                  );
                  writePollingCache(stateRef.current.polls, next);
                  return next;
                });
              } else {
                debouncedFetch();
              }
              return;
            }

            const incomingVote = normalizeVoteRow(payload?.new);
            if (!incomingVote) {
              debouncedFetch();
              return;
            }

            setVotes((prev) => {
              const next = mergeVoteIntoList(prev, incomingVote);
              writePollingCache(stateRef.current.polls, next);
              return next;
            });

            const voteKey = `vote:${incomingVote.poll_id}:${incomingVote.user_id}`;
            if (!isRecentLocalMutation(voteKey)) {
              triggerPollHighlight(incomingVote.poll_id);
            }
          }
        )
        .subscribe((status) => {
          if (cancelled || !isMountedRef.current) return;
          if (status === 'SUBSCRIBED') setRealtimeStatus('live');
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            setRealtimeStatus('reconnecting');
          } else if (status === 'CLOSED') {
            setRealtimeStatus('offline');
          }
        });
    };

    const joinTimer = window.setTimeout(() => {
      channel = setupChannel();
    }, STRICT_MODE_JOIN_DELAY_MS);

    const unsubEvent = onPortalEvent(POLLING_EVENT_NAME, debouncedFetch);

    const handleResume = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchRef.current > 12000) {
        fetchPollingData(false);
        if (channel) {
          supabase.removeChannel(channel);
          channel = setupChannel();
        }
      }
    };

    const handlePullRefresh = () => {
      void fetchPollingData(true);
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

    document.addEventListener('visibilitychange', handleResume, { passive: true });
    window.addEventListener('pageshow', handleResume, { passive: true });
    window.addEventListener('sifp013-pull-refresh', handlePullRefresh);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      cancelled = true;
      window.clearTimeout(joinTimer);
      debouncedFetch.cancel();
      unsubEvent();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('sifp013-pull-refresh', handlePullRefresh);
      window.removeEventListener('storage', handleStorageSync);
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [fetchPollingData, isRecentLocalMutation, triggerPollHighlight]);

  // Fallback heartbeat tiap 8 detik: hanya berjalan saat WebSocket belum/tidak berstatus 'live'
  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;

    const checkLiveDiff = async () => {
      if (
        !isMountedRef.current ||
        document.hidden ||
        realtimeStatusRef.current === 'live' ||
        headCheckInflightRef.current
      ) {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      headCheckInflightRef.current = true;
      try {
        const [pollsRes, votesRes] = await Promise.all([
          supabase
            .from('kelas_polls')
            .select(POLLS_SELECT_COLUMNS)
            .order('created_at', { ascending: false })
            .limit(10),
          supabase.from('kelas_poll_votes').select(VOTES_SELECT_COLUMNS),
        ]);

        if (!isMountedRef.current || pollsRes.error || votesRes.error) return;

        const remotePolls = Array.isArray(pollsRes.data)
          ? pollsRes.data.map(normalizePollRow).filter(Boolean)
          : [];
        const remoteVotes = normalizeVotesList(votesRes.data);

        const localSig = buildPollingSignature(stateRef.current.polls, stateRef.current.votes);
        const remoteSig = buildPollingSignature(remotePolls, remoteVotes);

        if (remoteSig !== localSig) {
          setPolls(remotePolls);
          setVotes(remoteVotes);
          writePollingCache(remotePolls, remoteVotes);
        }
      } catch {
        // Abaikan gangguan sementara
      } finally {
        headCheckInflightRef.current = false;
      }
    };

    const timerId = window.setInterval(checkLiveDiff, HEAD_CHECK_INTERVAL_MS);
    return () => window.clearInterval(timerId);
  }, []);

  const handleVote = async (poll, optionId) => {
    if (!poll?.id || !optionId || FORBIDDEN_KEYS.has(poll.id) || FORBIDDEN_KEYS.has(optionId)) {
      return;
    }

    if (!activeUserId) {
      showAlert?.('Masuk untuk memilih.', 'info');
      return;
    }

    if (!isOnline) {
      showAlert?.('Offline. Coba lagi saat online.', 'warning');
      return;
    }

    if (!poll.is_active) {
      showAlert?.('Polling sudah ditutup.', 'warning');
      return;
    }

    if (!isSupabaseConfigured || votingLockRef.current.has(poll.id)) return;
    triggerHaptic(10);
    votingLockRef.current.add(poll.id);
    setVotingPollId(poll.id);
    markLocalMutation(`vote:${poll.id}:${activeUserId}`);

    const prevVotes = votes;
    const optimisticVotes = mergeVoteIntoList(votes, {
      poll_id: poll.id,
      user_id: activeUserId,
      opsi_id: optionId,
    });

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
        showAlert?.(mapSupabaseError(error, 'Gagal menyimpan suara.'), 'error');
      } else {
        emitPortalEvent(POLLING_EVENT_NAME, { pollId: poll.id });
      }
    } catch (err) {
      if (isMountedRef.current) {
        setVotes(prevVotes);
        writePollingCache(polls, prevVotes);
      }
      showAlert?.(mapSupabaseError(err, 'Gagal menyimpan suara.'), 'error');
    } finally {
      votingLockRef.current.delete(poll.id);
      if (isMountedRef.current) setVotingPollId('');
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
    if (!isOnline) {
      showAlert?.('Offline. Draf tetap aman, publikasikan saat online.', 'warning');
      return;
    }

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
      showAlert?.('Pertanyaan wajib diisi.', 'error');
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
        showAlert?.('Akses admin ditolak.', 'error');
        return;
      }

      const { data: insertedRow, error } = await supabase
        .from('kelas_polls')
        .insert({
          pertanyaan: cleanQuestion,
          opsi: cleanedOpts,
          is_active: true,
          created_by: authCheck.email || activeUserEmail || activeUserId || null,
        })
        .select(POLLS_SELECT_COLUMNS)
        .single();

      if (!isMountedRef.current) return;

      if (error) {
        showAlert?.(mapSupabaseError(error, 'Gagal membuat polling.'), 'error');
        return;
      }

      if (insertedRow) {
        const normalized = normalizePollRow(insertedRow);
        if (normalized) {
          markLocalMutation(`poll:${normalized.id}`);
          setPolls((prev) => {
            const next = mergePollIntoList(prev, normalized);
            writePollingCache(next, stateRef.current.votes);
            return next;
          });
        }
      }

      triggerHaptic(10);
      setNewQuestion('');
      setNewOptions(['', '']);
      setShowCreateForm(false);
      showAlert?.('Polling dipublikasikan.', 'sukses');
      emitPortalEvent(POLLING_EVENT_NAME);
    } catch (err) {
      if (isMountedRef.current) {
        showAlert?.(mapSupabaseError(err, 'Gagal membuat polling.'), 'error');
      }
    } finally {
      actionLockRef.current = false;
      if (isMountedRef.current) setSubmittingPoll(false);
    }
  };

  const handleTogglePollStatus = async (poll) => {
    if (actionLockRef.current || !isSupabaseConfigured) return;
    if (!isOnline) {
      showAlert?.('Offline. Coba lagi saat online.', 'warning');
      return;
    }
    actionLockRef.current = true;
    setTogglingPollId(poll.id);
    markLocalMutation(`poll:${poll.id}`);

    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin ditolak.', 'error');
        return;
      }

      const nextStatus = !poll.is_active;
      const { error } = await supabase
        .from('kelas_polls')
        .update({ is_active: nextStatus })
        .eq('id', poll.id);

      if (error) {
        showAlert?.(mapSupabaseError(error, 'Gagal mengubah status polling.'), 'error');
        return;
      }

      if (isMountedRef.current) {
        setPolls((prev) => {
          const next = prev.map((p) =>
            p.id === poll.id ? { ...p, is_active: nextStatus } : p
          );
          writePollingCache(next, stateRef.current.votes);
          return next;
        });
      }
      showAlert?.(nextStatus ? 'Polling dibuka.' : 'Polling ditutup.', 'info');
      emitPortalEvent(POLLING_EVENT_NAME, { pollId: poll.id });
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal mengubah status polling.'), 'error');
    } finally {
      actionLockRef.current = false;
      if (isMountedRef.current) setTogglingPollId('');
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
    if (!isOnline) {
      showAlert?.('Offline. Coba lagi saat online.', 'warning');
      return;
    }
    actionLockRef.current = true;
    setDeletingPollId(pollId);
    setConfirmDeleteId('');

    try {
      const authCheck = await verifyAuthorizedAdmin(supabase);
      if (!authCheck.authorized) {
        showAlert?.('Akses admin ditolak.', 'error');
        return;
      }

      const { error } = await supabase.from('kelas_polls').delete().eq('id', pollId);
      if (error) {
        showAlert?.(mapSupabaseError(error, 'Gagal menghapus polling.'), 'error');
        return;
      }

      if (isMountedRef.current) {
        setPolls((prev) => {
          const next = prev.filter((p) => p.id !== pollId);
          writePollingCache(next, stateRef.current.votes.filter((v) => v.poll_id !== pollId));
          return next;
        });
        setVotes((prev) => prev.filter((v) => v.poll_id !== pollId));
      }

      showAlert?.('Polling dihapus.', 'sukses');
      emitPortalEvent(POLLING_EVENT_NAME, { pollId });
    } catch (err) {
      showAlert?.(mapSupabaseError(err, 'Gagal menghapus polling.'), 'error');
    } finally {
      actionLockRef.current = false;
      if (isMountedRef.current) setDeletingPollId('');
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

  const effectiveLiveState = !isOnline ? 'offline' : realtimeStatus;

  return (
    <section className="surface-sub rounded-2xl p-3.5 sm:p-4 space-y-3 animate-fade-in">
      {/* Header + Live Status */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-lg badge-info flex items-center justify-center shrink-0">
            <BarChart3 className="w-4 h-4" />
          </div>
          <div className="flex items-center gap-1.5 min-w-0">
            <h3 className="text-sm font-extrabold text-[var(--text-primary)] truncate">
              Polling
            </h3>
            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[var(--text-muted)] shrink-0">
              {effectiveLiveState === 'live' ? (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-success-text)] glow-dot-emerald" />
                  <span className="text-[var(--status-success-text)]">Live</span>
                </>
              ) : effectiveLiveState === 'offline' ? (
                <>
                  <WifiOff className="w-3 h-3 text-[var(--status-danger-text)]" />
                  <span className="text-[var(--status-danger-text)]">Offline</span>
                </>
              ) : (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-warning-text)] glow-dot-amber" />
                  <span className="text-[var(--status-warning-text)]">Sinkron...</span>
                </>
              )}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowCreateForm((prev) => !prev)}
              className={`${
                showCreateForm ? 'btn-ghost' : 'btn-primary tactile-btn'
              } min-h-[38px] px-3 py-1.5 text-xs`}
            >
              {showCreateForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{showCreateForm ? 'Batal' : 'Buat'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => fetchPollingData(true)}
            disabled={refreshing || !isOnline}
            aria-label="Segarkan polling"
            title="Segarkan polling"
            className="w-9 h-9 rounded-full bg-[var(--surface-1)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[var(--accent-royal)]' : ''}`}
            />
          </button>
        </div>
      </div>

      {/* Form Pembuatan Polling Admin */}
      {isAdmin && showCreateForm && (
        <form
          onSubmit={handleCreatePoll}
          className="p-3.5 rounded-xl bg-[var(--surface-1)] border border-[var(--border-widget)] space-y-2.5 animate-fade-in"
        >
          <input
            type="text"
            maxLength={220}
            value={newQuestion}
            onChange={(e) => setNewQuestion(e.target.value)}
            placeholder="Pertanyaan polling..."
            aria-label="Pertanyaan polling"
            className="w-full min-h-[42px] px-3 py-2 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
          />

          <div className="space-y-1.5">
            {newOptions.map((opt, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <input
                  type="text"
                  maxLength={100}
                  value={opt}
                  onChange={(e) =>
                    setNewOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                  }
                  placeholder={`Opsi ${idx + 1}`}
                  aria-label={`Opsi ${idx + 1}`}
                  className="flex-1 min-h-[40px] px-3 py-1.5 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-lg text-base sm:text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
                />
                {newOptions.length > 2 && (
                  <button
                    type="button"
                    onClick={() => handleRemoveOptionField(idx)}
                    aria-label={`Hapus opsi ${idx + 1}`}
                    className="w-10 h-10 rounded-full badge-danger flex items-center justify-center transition-transform duration-150 active:scale-95 cursor-pointer shrink-0"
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
                className="btn-ghost min-h-[38px] px-3 py-1.5 text-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Opsi</span>
              </button>
            ) : (
              <span className="text-[10.5px] font-semibold text-[var(--text-muted)]">
                Maks. 8 opsi
              </span>
            )}

            <button
              type="submit"
              disabled={submittingPoll || !isOnline}
              className="btn-success tactile-btn min-h-[38px] px-3.5 py-1.5 text-xs font-extrabold"
            >
              {submittingPoll && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{submittingPoll ? 'Menyimpan...' : 'Publikasikan'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Daftar Polling */}
      {loading ? (
        <div className="space-y-2" aria-hidden="true">
          <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
          <div className="skeleton-open-row w-full rounded-xl skeleton-shimmer" />
        </div>
      ) : polls.length === 0 ? (
        <div className="empty-line-compact px-1">
          <span className="inline-flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>Belum ada polling.</span>
          </span>
        </div>
      ) : (
        <div className="space-y-3">
          {polls.slice(0, 3).map((poll) => {
            const stat = voteStatsByPoll.get(poll.id) || { total: 0, counts: {}, userChoice: '' };
            const closed = !poll.is_active;
            const isHighlighted = highlightedPollId === poll.id;
            const isVotingThis = votingPollId === poll.id;
            const isTogglingThis = togglingPollId === poll.id;
            const isDeletingThis = deletingPollId === poll.id;

            return (
              <article
                key={poll.id}
                className={`p-3.5 rounded-xl bg-[var(--surface-1)] border transition-colors duration-150 space-y-2.5 ${
                  isHighlighted
                    ? 'border-[var(--accent-royal)] ring-2 ring-[var(--accent-royal-border)]'
                    : 'border-[var(--border-widget)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <h4 className="font-extrabold text-xs sm:text-sm text-[var(--text-primary)] leading-snug">
                      {poll.pertanyaan}
                    </h4>
                    {isHighlighted && (
                      <span className="badge-royal inline-flex items-center gap-1 text-[9.5px] font-extrabold px-1.5 py-0.5 rounded-full animate-fade-in">
                        <Sparkles className="w-2.5 h-2.5" />
                        <span>Suara baru</span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                        closed ? 'badge-danger' : 'badge-success'
                      }`}
                    >
                      {closed ? 'Ditutup' : 'Aktif'}
                    </span>

                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          disabled={isTogglingThis || !isOnline}
                          onClick={() => handleTogglePollStatus(poll)}
                          aria-label={closed ? 'Buka polling' : 'Tutup polling'}
                          title={closed ? 'Buka polling' : 'Tutup polling'}
                          className="badge-warning w-9 h-9 rounded-lg flex items-center justify-center cursor-pointer disabled:opacity-50 transition-transform duration-150 active:scale-95"
                        >
                          {isTogglingThis ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : closed ? (
                            <Unlock className="w-3.5 h-3.5" />
                          ) : (
                            <Lock className="w-3.5 h-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          disabled={isDeletingThis || !isOnline}
                          onClick={() => handleDeletePoll(poll.id)}
                          aria-label="Hapus polling"
                          title="Hapus polling"
                          className={`min-h-[36px] min-w-[36px] px-2 rounded-lg text-[10px] font-bold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 transition-transform duration-150 active:scale-95 ${
                            confirmDeleteId === poll.id ? 'btn-danger' : 'badge-danger'
                          }`}
                        >
                          {isDeletingThis ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                          {confirmDeleteId === poll.id && <span>Hapus?</span>}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="hover-dim-list space-y-1.5">
                  {poll.options.map((opt) => {
                    const count = stat.counts[opt.id] || 0;
                    const pct = stat.total > 0 ? Math.round((count / stat.total) * 100) : 0;
                    const selected = stat.userChoice === opt.id;

                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={closed || isVotingThis || !isOnline}
                        aria-pressed={selected}
                        onClick={() => handleVote(poll, opt.id)}
                        className={`hover-dim-item w-full min-h-[40px] text-left relative overflow-hidden rounded-xl border px-3 py-2 transition-[opacity,border-color,transform] duration-150 active:scale-[0.99] disabled:opacity-60 ${
                          closed
                            ? 'cursor-default'
                            : 'cursor-pointer hover:border-[var(--accent-royal-border)]'
                        } ${
                          selected
                            ? 'bg-[var(--surface-sub)] glow-density-active'
                            : 'bg-[var(--surface-sub)] border-[var(--border-widget)]'
                        }`}
                      >
                        <div
                          className={`absolute inset-y-0 left-0 transition-[width] duration-300 ease-out ${
                            selected ? 'bg-[var(--accent-royal-soft)]' : 'bg-[var(--bg-muted)]'
                          }`}
                          style={{ width: `${pct}%` }}
                        />

                        <div className="relative flex items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5 min-w-0">
                            {selected ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent-royal)] shrink-0" />
                            ) : (
                              <Check className="w-3.5 h-3.5 text-transparent shrink-0" />
                            )}
                            <span className="truncate">{opt.label}</span>
                          </span>

                          <span
                            className={`font-extrabold shrink-0 tabular-nums ${
                              selected
                                ? 'text-[var(--accent-royal)]'
                                : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            {count > 0 ? `${pct}% (${count})` : `${pct}%`}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] pt-0.5">
                  <span className="inline-flex items-center gap-1 font-semibold tabular-nums">
                    <Users className="w-3 h-3" />
                    <span>{stat.total} suara</span>
                  </span>

                  {!activeUserId && !closed && typeof setActiveTab === 'function' && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('login')}
                      className="inline-flex items-center gap-1 font-bold text-[var(--accent-royal)] hover:underline cursor-pointer"
                    >
                      <LogIn className="w-3 h-3" />
                      <span>Masuk untuk memilih</span>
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