import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import SafeAvatar from './SafeAvatar';
import { normalizeEmail, sanitizePlainText } from '../utils/portalUtils';
import { getActiveMentionQuery } from '../utils/mentionHelper';
import {
  ContributorBadge,
  FormattedText,
  InlineFormattedSnippet,
  MAX_ATTACHMENTS,
  MediaGallery,
  UPLOAD_PLATFORMS,
  formatFullTimestamp,
  formatTimeShort,
  getInitials,
  getKategoriLabel,
  getKategoriStyle,
  normalizeAgreeEmails,
  parseAttachmentLinks,
  parseMediaInfo,
  validateThirdPartyMediaUrl,
} from '../utils/forumHelpers';
import {
  ArrowDownUp,
  Award,
  Bold,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code,
  CornerDownRight,
  Edit3,
  ExternalLink,
  Eye,
  Flame,
  Lock,
  MessageSquare,
  Pin,
  Plus,
  Quote,
  Reply,
  Send,
  Share2,
  ShieldCheck,
  Sparkles,
  ThumbsUp,
  Trash2,
  Unlock,
  UploadCloud,
  X,
} from 'lucide-react';

const MAX_JUDUL_LENGTH = 140;
const MAX_KONTEN_LENGTH = 5000;
const MAX_COMMENT_LENGTH = 3000;
const MAX_VISUAL_NEST_DEPTH = 3;
const TYPING_THROTTLE_MS = 1800;
const TYPING_EXPIRE_MS = 3500;

const REACTION_ITEMS = [
  { key: 'like', emoji: '👍', label: 'Suka' },
  { key: 'fire', emoji: '🔥', label: 'Mantap' },
  { key: 'idea', emoji: '💡', label: 'Ide' },
  { key: 'laugh', emoji: '😂', label: 'Lucu' },
  { key: 'clap', emoji: '👏', label: 'Apresiasi' },
  { key: 'heart', emoji: '❤️', label: 'Terima Kasih' },
];

function sanitizeModalInput(rawVal, maxLen, preserveNewlines = true) {
  return sanitizePlainText(rawVal, { maxLen, preserveNewlines });
}

function getReplyDraftKey(threadId) {
  return `sifp013_reply_draft_v1_${String(threadId)}`;
}

function readSessionReplyDraft(threadId) {
  if (threadId === null || threadId === undefined) return '';
  try {
    return sessionStorage.getItem(getReplyDraftKey(threadId)) || '';
  } catch {
    return '';
  }
}

function writeSessionReplyDraft(threadId, value) {
  if (threadId === null || threadId === undefined) return;
  try {
    const key = getReplyDraftKey(threadId);
    if (value && value.trim()) {
      sessionStorage.setItem(key, value);
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    // Abaikan jika sessionStorage dibatasi
  }
}

function formatBlockquoteSnippet(rawText) {
  const clean = sanitizeModalInput(rawText, 420, true);
  if (!clean) return '';
  return clean
    .split('\n')
    .map((line) => `> ${line.trim()}`)
    .join('\n');
}

function deriveMentionHandle(displayName, email) {
  const base = (displayName || email?.split('@')[0] || '')
    .trim()
    .split(/\s+/)[0]
    .replace(/[^a-zA-Z0-9_.-]/g, '');
  return base.length >= 2 ? base : '';
}

function buildCommentTree(flatComments, sortMode, solutionCommentId, localAgrees) {
  const nodesById = new Map();
  const list = Array.isArray(flatComments) ? flatComments : [];

  list.forEach((c) => {
    nodesById.set(String(c.id), {
      ...c,
      children: [],
      isOrphan: false,
    });
  });

  const roots = [];

  list.forEach((c) => {
    const node = nodesById.get(String(c.id));
    const parentKey =
      c.parent_id !== null && c.parent_id !== undefined ? String(c.parent_id) : '';
    if (parentKey && parentKey !== String(c.id) && nodesById.has(parentKey)) {
      nodesById.get(parentKey).children.push(node);
    } else {
      if (parentKey) {
        node.isOrphan = true;
      }
      roots.push(node);
    }
  });

  const sortChronoAsc = (a, b) =>
    (new Date(a.created_at || 0).getTime() || 0) - (new Date(b.created_at || 0).getTime() || 0);

  const sortChildrenRecursive = (nodeList) => {
    nodeList.sort(sortChronoAsc);
    nodeList.forEach((n) => {
      if (n.children.length > 0) {
        sortChildrenRecursive(n.children);
      }
    });
  };

  roots.forEach((r) => {
    if (r.children.length > 0) {
      sortChildrenRecursive(r.children);
    }
  });

  const solStr = solutionCommentId ? String(solutionCommentId) : '';

  roots.sort((a, b) => {
    if (sortMode === 'terbaik') {
      const aSol = solStr && String(a.id) === solStr ? 1 : 0;
      const bSol = solStr && String(b.id) === solStr ? 1 : 0;
      if (bSol !== aSol) return bSol - aSol;

      const aAgree = normalizeAgreeEmails(a, localAgrees).length;
      const bAgree = normalizeAgreeEmails(b, localAgrees).length;
      if (bAgree !== aAgree) return bAgree - aAgree;
      return sortChronoAsc(a, b);
    }
    if (sortMode === 'terbaru') {
      return (
        (new Date(b.created_at || 0).getTime() || 0) -
        (new Date(a.created_at || 0).getTime() || 0)
      );
    }
    return sortChronoAsc(a, b);
  });

  return roots;
}

const CommentNode = memo(function CommentNode({
  node,
  depth = 0,
  thread,
  isGuest,
  normalizedUserEmail,
  isAdmin,
  solutionCommentId,
  topAgreedCommentId,
  localAgrees,
  votingThreadId,
  editingCommentId,
  editingCommentText,
  savingCommentEdit,
  resolveAuthorProfile,
  onStartEditComment,
  onChangeEditCommentText,
  onCancelEditComment,
  onConfirmEditComment,
  onRequestDeleteComment,
  onToggleAgree,
  onToggleSolution,
  onReplyToComment,
  onQuoteComment,
}) {
  const [collapsed, setCollapsed] = useState(false);

  const commentAuthorEmail = normalizeEmail(node.author_email);
  const threadAuthorEmail = normalizeEmail(thread.author_email);
  const isThreadOwner = Boolean(threadAuthorEmail) && threadAuthorEmail === normalizedUserEmail;
  const isCommentOwner = Boolean(commentAuthorEmail) && commentAuthorEmail === normalizedUserEmail;
  const isThreadCreator = Boolean(commentAuthorEmail) && commentAuthorEmail === threadAuthorEmail;

  const authorInfo = resolveAuthorProfile(node.author_email, node.author_name);
  const agreeEmails = normalizeAgreeEmails(node, localAgrees);
  const hasAgreed =
    !isGuest && Boolean(normalizedUserEmail) && agreeEmails.includes(normalizedUserEmail);

  const isOfficialSolution =
    Boolean(solutionCommentId) && String(solutionCommentId) === String(node.id);
  const isTopAgreed =
    !isOfficialSolution &&
    Boolean(topAgreedCommentId) &&
    String(topAgreedCommentId) === String(node.id) &&
    agreeEmails.length > 0;

  const isTemp = String(node.id).startsWith('temp-');
  const isEditingThis = String(editingCommentId) === String(node.id);
  const canEditOrDelete = !isGuest && !isTemp && (isAdmin || isCommentOwner);
  const canMarkSolution = !isGuest && !isTemp && (isAdmin || isThreadOwner);
  const canReply = !isTemp && (!thread.is_locked || isAdmin);

  const visualDepth = Math.min(depth, MAX_VISUAL_NEST_DEPTH);
  const indentClass =
    visualDepth === 0
      ? ''
      : visualDepth === 1
      ? 'ml-3 sm:ml-6 pl-3 border-l-2 border-[#BAE6FD]'
      : visualDepth === 2
      ? 'ml-3 sm:ml-5 pl-3 border-l-2 border-[#D3E1F0]'
      : 'ml-2 sm:ml-4 pl-2.5 border-l-2 border-[#E8F0F8]';

  return (
    <div id={`comment-node-${node.id}`} className={`space-y-2.5 ${indentClass}`}>
      <div
        className={`rounded-2xl border p-3.5 sm:p-4 transition ${
          isOfficialSolution
            ? 'bg-emerald-50/75 border-emerald-300 ring-1 ring-emerald-200/70'
            : isTopAgreed
            ? 'bg-[#F0F9FF]/75 border-[#38BDF8]/65'
            : 'bg-white border-[#D3E1F0] hover:border-[#B8CCE0]'
        }`}
      >
        {/* Header Komentar */}
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <SafeAvatar
              src={authorInfo.avatarUrl}
              alt={authorInfo.displayName}
              className="w-6 h-6 rounded-full object-cover border border-[#D3E1F0] shrink-0 bg-white"
              fallback={
                <span className="w-6 h-6 rounded-full bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/35 text-[10px] font-extrabold inline-flex items-center justify-center shrink-0">
                  {getInitials(authorInfo.displayName)}
                </span>
              }
            />
            <span className="text-xs font-extrabold text-[#0B1324] truncate max-w-[160px] sm:max-w-[220px]">
              {authorInfo.displayName}
            </span>

            {isThreadCreator && (
              <span className="text-[9.5px] font-extrabold px-1.5 py-0.2 rounded bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/40">
                Pembuat
              </span>
            )}

            <ContributorBadge points={authorInfo.points} email={node.author_email} compact />

            {isOfficialSolution && (
              <span className="inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-600 text-white shadow-2xs">
                <CheckCircle2 className="w-3 h-3" />
                <span>Solusi</span>
              </span>
            )}

            {isTopAgreed && (
              <span className="inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-[#F0F9FF] text-[#0369A1] border border-[#38BDF8]">
                <Award className="w-3 h-3" />
                <span>Teratas</span>
              </span>
            )}

            {node.isOrphan && (
              <span className="text-[10px] font-semibold text-[#64748B] bg-[#F3F7FC] px-1.5 py-0.5 rounded border border-[#D3E1F0]">
                Balasan lanjutan
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span
              title={formatFullTimestamp(node.created_at)}
              className="text-[11px] text-[#64748B]"
            >
              {isTemp ? 'Mengirim...' : formatTimeShort(node.created_at)}
            </span>
          </div>
        </div>

        {/* Konten / Form Edit Komentar */}
        {isEditingThis ? (
          <div className="space-y-2 my-2">
            <textarea
              rows="3"
              maxLength={MAX_COMMENT_LENGTH}
              value={editingCommentText}
              aria-label="Edit isi balasan"
              onChange={(e) => onChangeEditCommentText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  onConfirmEditComment(node);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancelEditComment();
                }
              }}
              className="w-full p-2.5 bg-[#F3F7FC] focus:bg-white border border-[#38BDF8] rounded-xl text-xs sm:text-sm text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-[#64748B] tabular-nums">
                {editingCommentText.length}/{MAX_COMMENT_LENGTH}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onCancelEditComment}
                  disabled={savingCommentEdit}
                  className="px-2.5 py-1 rounded-lg bg-[#E8F0F8] hover:bg-[#D3E1F0] text-[#334155] text-xs font-bold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={() => onConfirmEditComment(node)}
                  disabled={savingCommentEdit}
                  className="px-3 py-1 rounded-lg bg-[#0A1326] hover:bg-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                >
                  <Check className="w-3 h-3" />
                  <span>{savingCommentEdit ? 'Menyimpan...' : 'Simpan'}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div
            data-quotable-author={authorInfo.displayName}
            className="text-xs sm:text-[13.5px] text-[#1E293B] leading-relaxed whitespace-pre-line break-words select-text"
          >
            <FormattedText text={node.konten} maxChars={1600} />
          </div>
        )}

        {/* Bar Aksi Komentar */}
        {!isEditingThis && (
          <div className="mt-2.5 pt-2 border-t border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={hasAgreed}
                disabled={isTemp || votingThreadId === thread.id}
                onClick={(e) => onToggleAgree(e, node, thread)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-extrabold border transition active:scale-[0.97] cursor-pointer disabled:opacity-50 ${
                  hasAgreed
                    ? 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/50'
                    : 'bg-[#F3F7FC] hover:bg-[#E8F0F8] text-[#334155] border-[#D3E1F0]'
                }`}
              >
                <ThumbsUp
                  className={`w-3 h-3 ${hasAgreed ? 'fill-[#38BDF8] text-[#38BDF8]' : ''}`}
                />
                <span>Setuju</span>
                {agreeEmails.length > 0 && (
                  <span className="tabular-nums opacity-90">({agreeEmails.length})</span>
                )}
              </button>

              {canMarkSolution && (
                <button
                  type="button"
                  aria-pressed={isOfficialSolution}
                  onClick={() => onToggleSolution(thread.id, node.id)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-extrabold border transition active:scale-[0.97] cursor-pointer ${
                    isOfficialSolution
                      ? 'bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700'
                      : 'bg-white hover:bg-emerald-50 text-[#334155] hover:text-emerald-700 border-[#D3E1F0] hover:border-emerald-300'
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  <span>{isOfficialSolution ? 'Lepas Solusi' : 'Tandai Solusi'}</span>
                </button>
              )}

              {canReply && (
                <button
                  type="button"
                  onClick={() => onReplyToComment(node, authorInfo.displayName)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold text-[#334155] hover:text-[#0B1324] hover:bg-[#E8F0F8] transition cursor-pointer"
                >
                  <Reply className="w-3 h-3" />
                  <span>Balas</span>
                </button>
              )}

              {canReply && (
                <button
                  type="button"
                  onClick={() => onQuoteComment(node, authorInfo.displayName)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold text-[#64748B] hover:text-[#0369A1] hover:bg-[#F0F9FF] transition cursor-pointer"
                >
                  <Quote className="w-3 h-3" />
                  <span>Kutip</span>
                </button>
              )}
            </div>

            {canEditOrDelete && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onStartEditComment(node)}
                  aria-label="Edit balasan"
                  className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0369A1] hover:bg-[#F0F9FF] transition cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onRequestDeleteComment(node)}
                  aria-label="Hapus balasan"
                  className="p-1.5 rounded-lg text-[#64748B] hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sub-tree Balasan Berjenjang */}
      {node.children.length > 0 && (
        <div className="space-y-2">
          <button
            type="button"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0369A1] hover:text-[#0B1324] px-2 py-0.5 rounded-md hover:bg-[#F0F9FF] transition cursor-pointer"
          >
            {collapsed ? (
              <>
                <ChevronDown className="w-3.5 h-3.5" />
                <span>Tampilkan {node.children.length} balasan</span>
              </>
            ) : (
              <>
                <ChevronUp className="w-3.5 h-3.5" />
                <span>Sembunyikan {node.children.length} balasan</span>
              </>
            )}
          </button>

          {!collapsed && (
            <div className="space-y-2.5">
              {node.children.map((childNode) => (
                <CommentNode
                  key={childNode.id}
                  node={childNode}
                  depth={depth + 1}
                  thread={thread}
                  isGuest={isGuest}
                  normalizedUserEmail={normalizedUserEmail}
                  isAdmin={isAdmin}
                  solutionCommentId={solutionCommentId}
                  topAgreedCommentId={topAgreedCommentId}
                  localAgrees={localAgrees}
                  votingThreadId={votingThreadId}
                  editingCommentId={editingCommentId}
                  editingCommentText={editingCommentText}
                  savingCommentEdit={savingCommentEdit}
                  resolveAuthorProfile={resolveAuthorProfile}
                  onStartEditComment={onStartEditComment}
                  onChangeEditCommentText={onChangeEditCommentText}
                  onCancelEditComment={onCancelEditComment}
                  onConfirmEditComment={onConfirmEditComment}
                  onRequestDeleteComment={onRequestDeleteComment}
                  onToggleAgree={onToggleAgree}
                  onToggleSolution={onToggleSolution}
                  onReplyToComment={onReplyToComment}
                  onQuoteComment={onQuoteComment}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export default function ThreadDetailModal({
  thread,
  comments = [],
  isGuest,
  userEmail,
  normalizedUserEmail,
  currentUserName,
  isAdmin,
  isBookmarked,
  solutionCommentId,
  reactionsMap,
  localAgrees,
  votingThreadId,
  mentionCandidates,
  resolveAuthorProfile,
  hasPrevThread,
  hasNextThread,
  onPrevThread,
  onNextThread,
  onClose,
  onToggleUpvote,
  onToggleBookmark,
  onShareThreadInfo,
  onToggleReaction,
  onTogglePin,
  onToggleLock,
  onSaveEditThread,
  onRequestDeleteThread,
  onAddComment,
  onSaveEditComment,
  onRequestDeleteComment,
  onToggleAgree,
  onToggleSolution,
  onOpenLightbox,
  requireLogin,
  notifyAlert,
  triggerAutoToast,
}) {
  const threadId = thread?.id ?? null;
  const threadAuthorEmail = normalizeEmail(thread?.author_email);
  const isThreadOwner =
    !isGuest && Boolean(threadAuthorEmail) && threadAuthorEmail === normalizedUserEmail;
  const canEditThread = !isGuest && (isAdmin || isThreadOwner);
  const canDeleteThread = !isGuest && (isAdmin || isThreadOwner);

  // State Edit Thread
  const [isEditingThread, setIsEditingThread] = useState(false);
  const [editJudul, setEditJudul] = useState('');
  const [editKonten, setEditKonten] = useState('');
  const [editLinks, setEditLinks] = useState(['']);
  const [editComposerTab, setEditComposerTab] = useState('write');
  const [showEditUploadHelper, setShowEditUploadHelper] = useState(false);
  const [savingThreadEdit, setSavingThreadEdit] = useState(false);

  // State Komentar & Urutan
  const [commentSort, setCommentSort] = useState('terbaik');
  const [onlyAgreedComments, setOnlyAgreedComments] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState(null);
  const [editingCommentText, setEditingCommentText] = useState('');
  const [savingCommentEdit, setSavingCommentEdit] = useState(false);

  // State Form Balasan Baru
  const [replyText, setReplyText] = useState(() => readSessionReplyDraft(threadId));
  const [replyTab, setReplyTab] = useState('write');
  const [replyTarget, setReplyTarget] = useState(null);
  const [sendingReply, setSendingReply] = useState(false);

  // State @Mention Autocomplete Balasan
  const [mentionState, setMentionState] = useState(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);

  // State Highlight-to-Quote Floating Button
  const [selectionQuote, setSelectionQuote] = useState(null);

  // State Realtime Typing Indicator
  const [typingUsers, setTypingUsers] = useState({});

  const scrollContainerRef = useRef(null);
  const quotableAreaRef = useRef(null);
  const replyTextareaRef = useRef(null);
  const editKontenRef = useRef(null);
  const typingChannelRef = useRef(null);
  const lastTypingSentAtRef = useRef(0);
  const sendingReplyRef = useRef(false);
  const mouseDownOnBackdropRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Kunci scroll halaman latar saat modal aktif tanpa merusak modal lain di bawahnya
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      const hasOtherModal = Boolean(
        document.querySelector('[data-confirm-modal="true"], [data-portal-modal="true"]')
      );
      if (!hasOtherModal) {
        document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
      }
    };
  }, []);

  // Reset state lokal saat berpindah thread lewat tombol Prev / Next
  useEffect(() => {
    setIsEditingThread(false);
    setEditComposerTab('write');
    setShowEditUploadHelper(false);
    setEditingCommentId(null);
    setEditingCommentText('');
    setReplyTarget(null);
    setMentionState(null);
    setSelectionQuote(null);
    setReplyTab('write');
    setTypingUsers({});
    setReplyText(readSessionReplyDraft(threadId));
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [threadId]);

  // Persist draft balasan per thread di sessionStorage
  useEffect(() => {
    writeSessionReplyDraft(threadId, replyText);
  }, [threadId, replyText]);

  // Supabase Realtime Broadcast untuk indikator sedang mengetik
  useEffect(() => {
    if (!threadId || !isSupabaseConfigured) return undefined;

    const channel = supabase.channel(`forum-typing-${threadId}`, {
      config: { broadcast: { self: false } },
    });

    channel
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        if (!isMountedRef.current || !payload || typeof payload !== 'object') return;
        const senderEmail = normalizeEmail(payload.email);
        if (!senderEmail || senderEmail === normalizedUserEmail) return;

        const cleanName = sanitizeModalInput(
          payload.name || senderEmail.split('@')[0],
          40,
          false
        );
        if (!cleanName) return;

        setTypingUsers((prev) => ({
          ...prev,
          [senderEmail]: {
            name: cleanName,
            ts: Date.now(),
          },
        }));
      })
      .subscribe();

    typingChannelRef.current = channel;

    const cleanupInterval = window.setInterval(() => {
      const now = Date.now();
      setTypingUsers((prev) => {
        const keys = Object.keys(prev);
        if (keys.length === 0) return prev;
        let changed = false;
        const next = {};
        keys.forEach((k) => {
          if (now - prev[k].ts <= TYPING_EXPIRE_MS) {
            next[k] = prev[k];
          } else {
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    }, 1000);

    return () => {
      window.clearInterval(cleanupInterval);
      typingChannelRef.current = null;
      supabase.removeChannel(channel);
    };
  }, [threadId, normalizedUserEmail]);

  const broadcastTypingSignal = useCallback(() => {
    if (isGuest || !normalizedUserEmail || !typingChannelRef.current || !isSupabaseConfigured) {
      return;
    }
    const now = Date.now();
    if (now - lastTypingSentAtRef.current < TYPING_THROTTLE_MS) return;
    lastTypingSentAtRef.current = now;

    const safeName = sanitizeModalInput(
      currentUserName || userEmail?.split('@')[0] || 'Anggota',
      40,
      false
    );

    typingChannelRef.current
      .send({
        type: 'broadcast',
        event: 'typing',
        payload: {
          email: normalizedUserEmail,
          name: safeName,
          ts: now,
        },
      })
      .catch(() => {});
  }, [isGuest, normalizedUserEmail, currentUserName, userEmail]);

  // Pintasan keyboard modal: Escape & Navigasi Prev/Next (hormat ConfirmModal & Lightbox)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (
        document.querySelector('[data-confirm-modal="true"], [data-forum-lightbox="true"]')
      ) {
        return;
      }

      const tag = (e.target?.tagName || '').toLowerCase();
      const isInput =
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        e.target?.isContentEditable;

      if (e.key === 'Escape') {
        if (mentionState) {
          e.preventDefault();
          setMentionState(null);
          return;
        }
        if (selectionQuote) {
          e.preventDefault();
          setSelectionQuote(null);
          return;
        }
        if (editingCommentId) {
          e.preventDefault();
          setEditingCommentId(null);
          return;
        }
        if (isEditingThread) {
          e.preventDefault();
          setIsEditingThread(false);
          return;
        }
        e.preventDefault();
        onClose();
        return;
      }

      if (!isInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'ArrowLeft' && hasPrevThread) {
          e.preventDefault();
          onPrevThread();
        } else if (e.key === 'ArrowRight' && hasNextThread) {
          e.preventDefault();
          onNextThread();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    mentionState,
    selectionQuote,
    editingCommentId,
    isEditingThread,
    hasPrevThread,
    hasNextThread,
    onPrevThread,
    onNextThread,
    onClose,
  ]);

  // Highlight-to-Quote listener
  const evaluateTextSelection = useCallback(() => {
    if (isGuest || (thread?.is_locked && !isAdmin)) {
      setSelectionQuote(null);
      return;
    }

    const sel = window.getSelection?.();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionQuote(null);
      return;
    }

    const rawSelected = sel.toString().trim();
    if (rawSelected.length < 3 || rawSelected.length > 450) {
      setSelectionQuote(null);
      return;
    }

    const container = quotableAreaRef.current;
    if (!container) {
      setSelectionQuote(null);
      return;
    }

    const anchorEl =
      sel.anchorNode?.nodeType === Node.ELEMENT_NODE
        ? sel.anchorNode
        : sel.anchorNode?.parentElement;
    const focusEl =
      sel.focusNode?.nodeType === Node.ELEMENT_NODE
        ? sel.focusNode
        : sel.focusNode?.parentElement;

    if (!anchorEl || !focusEl || !container.contains(anchorEl) || !container.contains(focusEl)) {
      setSelectionQuote(null);
      return;
    }

    if (anchorEl.closest('input, textarea, button, a')) {
      setSelectionQuote(null);
      return;
    }

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      setSelectionQuote(null);
      return;
    }

    const authorAttr = anchorEl
      .closest('[data-quotable-author]')
      ?.getAttribute('data-quotable-author');
    const clampedLeft = Math.min(
      Math.max(16, rect.left + rect.width / 2 - 44),
      window.innerWidth - 110
    );
    const clampedTop = Math.max(16, rect.top - 42);

    setSelectionQuote({
      text: rawSelected,
      authorName: authorAttr || '',
      top: clampedTop,
      left: clampedLeft,
    });
  }, [isGuest, thread?.is_locked, isAdmin]);

  const handleApplySelectionQuote = useCallback(() => {
    if (!selectionQuote) return;
    const quotedBlock = formatBlockquoteSnippet(selectionQuote.text);
    if (!quotedBlock) {
      setSelectionQuote(null);
      return;
    }

    const handle = deriveMentionHandle(selectionQuote.authorName, '');
    const attribution = handle ? `@${handle}\n` : '';
    const insertion = `${attribution}${quotedBlock}\n\n`;

    setReplyTab('write');
    setReplyText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${insertion}` : insertion));
    setSelectionQuote(null);

    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // Abaikan
    }

    triggerAutoToast?.('Kutipan ditambahkan.');

    window.setTimeout(() => {
      const el = replyTextareaRef.current;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    }, 40);
  }, [selectionQuote, triggerAutoToast]);

  const authorInfo = useMemo(
    () => resolveAuthorProfile(thread?.author_email, thread?.author_name),
    [resolveAuthorProfile, thread?.author_email, thread?.author_name]
  );

  const upvoteList = Array.isArray(thread?.upvotes) ? thread.upvotes : [];
  const isUpvoted =
    !isGuest && upvoteList.some((em) => normalizeEmail(em) === normalizedUserEmail);

  const topAgreedCommentId = useMemo(() => {
    let bestId = null;
    let bestCount = 0;
    const chrono = [...comments].sort(
      (a, b) =>
        (new Date(a.created_at || 0).getTime() || 0) -
        (new Date(b.created_at || 0).getTime() || 0)
    );
    chrono.forEach((c) => {
      const count = normalizeAgreeEmails(c, localAgrees).length;
      if (count > bestCount) {
        bestCount = count;
        bestId = c.id;
      }
    });
    return bestCount > 0 ? bestId : null;
  }, [comments, localAgrees]);

  const officialSolutionComment = useMemo(() => {
    if (!solutionCommentId) return null;
    return comments.find((c) => String(c.id) === String(solutionCommentId)) || null;
  }, [comments, solutionCommentId]);

  const filteredComments = useMemo(() => {
    if (!onlyAgreedComments) return comments;
    const solStr = solutionCommentId ? String(solutionCommentId) : '';
    return comments.filter((c) => {
      const agrees = normalizeAgreeEmails(c, localAgrees).length;
      return agrees > 0 || (solStr && String(c.id) === solStr);
    });
  }, [comments, onlyAgreedComments, solutionCommentId, localAgrees]);

  const commentTree = useMemo(
    () => buildCommentTree(filteredComments, commentSort, solutionCommentId, localAgrees),
    [filteredComments, commentSort, solutionCommentId, localAgrees]
  );

  const agreedOrSolvedCount = useMemo(() => {
    const solStr = solutionCommentId ? String(solutionCommentId) : '';
    return comments.filter((c) => {
      const agrees = normalizeAgreeEmails(c, localAgrees).length;
      return agrees > 0 || (solStr && String(c.id) === solStr);
    }).length;
  }, [comments, solutionCommentId, localAgrees]);

  const typingNamesList = useMemo(
    () => Object.values(typingUsers).map((u) => u.name),
    [typingUsers]
  );

  // @Mention filter untuk reply composer (anti-ReDoS)
  const filteredMentions = useMemo(() => {
    if (!mentionState) return [];
    const q = mentionState.query.toLowerCase();
    return (mentionCandidates || [])
      .filter(
        (cand) =>
          !q ||
          cand.handle.toLowerCase().includes(q) ||
          cand.label.toLowerCase().includes(q) ||
          cand.subLabel.toLowerCase().includes(q)
      )
      .slice(0, 6);
  }, [mentionState, mentionCandidates]);

  const evaluateReplyMentionTrigger = useCallback((textVal, cursorPos) => {
    const active = getActiveMentionQuery(textVal, cursorPos);
    if (!active) {
      setMentionState(null);
      return;
    }
    setMentionState({
      startIndex: active.startIndex,
      endIndex: active.endIndex,
      query: active.query,
    });
    setMentionActiveIdx(0);
  }, []);

  const handleSelectReplyMention = useCallback(
    (candidate) => {
      if (!mentionState || !candidate) return;
      const before = replyText.slice(0, mentionState.startIndex);
      const after = replyText.slice(mentionState.endIndex);
      const inserted = `@${candidate.handle} `;
      const nextText = `${before}${inserted}${after}`;
      const nextCursor = before.length + inserted.length;

      setReplyText(nextText);
      setMentionState(null);

      window.setTimeout(() => {
        const el = replyTextareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      }, 10);
    },
    [mentionState, replyText]
  );

  const handleInsertReplySnippet = (prefix, suffix = '', placeholder = 'teks') => {
    setReplyTab('write');
    const el = replyTextareaRef.current;
    if (!el) {
      setReplyText((prev) => `${prev}${prev ? ' ' : ''}${prefix}${placeholder}${suffix}`);
      return;
    }
    const start = el.selectionStart ?? replyText.length;
    const end = el.selectionEnd ?? replyText.length;
    const needsSpace =
      prefix === '@' && start > 0 && !/[\s([{\n]/.test(replyText[start - 1]);
    const effectivePrefix = needsSpace ? ' @' : prefix;
    const selected = replyText.slice(start, end) || placeholder;
    const nextVal = `${replyText.slice(0, start)}${effectivePrefix}${selected}${suffix}${replyText.slice(end)}`;
    setReplyText(nextVal);
    setMentionState(null);
    window.setTimeout(() => {
      el.focus();
      const cursorStart = start + effectivePrefix.length;
      el.setSelectionRange(cursorStart, cursorStart + selected.length);
      if (prefix === '@') {
        evaluateReplyMentionTrigger(nextVal, cursorStart + selected.length);
      }
    }, 10);
  };

  // Handlers Edit Thread
  const handleStartEditThread = () => {
    const parsedLinks = parseAttachmentLinks(thread.link_lampiran);
    setEditJudul(thread.judul || '');
    setEditKonten(thread.konten || '');
    setEditLinks(parsedLinks.length > 0 ? parsedLinks : ['']);
    setEditComposerTab('write');
    setShowEditUploadHelper(false);
    setIsEditingThread(true);
  };

  const handleInsertEditSnippet = (prefix, suffix = '', placeholder = 'teks') => {
    setEditComposerTab('write');
    const el = editKontenRef.current;
    if (!el) {
      setEditKonten((prev) => `${prev}${prev ? ' ' : ''}${prefix}${placeholder}${suffix}`);
      return;
    }
    const start = el.selectionStart ?? editKonten.length;
    const end = el.selectionEnd ?? editKonten.length;
    const selected = editKonten.slice(start, end) || placeholder;
    const nextVal = `${editKonten.slice(0, start)}${prefix}${selected}${suffix}${editKonten.slice(end)}`;
    setEditKonten(nextVal);
    window.setTimeout(() => {
      el.focus();
      const cursorStart = start + prefix.length;
      el.setSelectionRange(cursorStart, cursorStart + selected.length);
    }, 10);
  };

  const handleSaveThreadChanges = async (e) => {
    e?.preventDefault();
    if (savingThreadEdit) return;
    setSavingThreadEdit(true);
    try {
      const ok = await onSaveEditThread(thread.id, {
        judul: editJudul,
        konten: editKonten,
        links: editLinks,
      });
      if (ok && isMountedRef.current) {
        setIsEditingThread(false);
      }
    } finally {
      if (isMountedRef.current) setSavingThreadEdit(false);
    }
  };

  // Handlers Edit Komentar
  const handleStartEditComment = useCallback((comment) => {
    setEditingCommentId(comment.id);
    setEditingCommentText(comment.konten || '');
  }, []);

  const handleCancelEditComment = useCallback(() => {
    setEditingCommentId(null);
    setEditingCommentText('');
  }, []);

  const handleConfirmEditComment = useCallback(
    async (comment) => {
      if (savingCommentEdit) return;
      setSavingCommentEdit(true);
      try {
        const ok = await onSaveEditComment(comment, editingCommentText);
        if (ok && isMountedRef.current) {
          setEditingCommentId(null);
          setEditingCommentText('');
        }
      } finally {
        if (isMountedRef.current) setSavingCommentEdit(false);
      }
    },
    [savingCommentEdit, onSaveEditComment, editingCommentText]
  );

  // Handlers Balas & Kutip Komentar
  const handleReplyToComment = useCallback((comment, displayName) => {
    const handle = deriveMentionHandle(displayName, comment.author_email);
    const snippet =
      (comment.konten || '').length > 75
        ? `${comment.konten.slice(0, 75).trimEnd()}...`
        : comment.konten || '';

    setReplyTarget({
      id: comment.id,
      authorName: displayName,
      snippet,
    });
    setReplyTab('write');

    if (handle) {
      setReplyText((prev) => {
        const prefix = `@${handle} `;
        return prev.trim().startsWith(`@${handle}`) ? prev : `${prefix}${prev}`;
      });
    }

    window.setTimeout(() => {
      const el = replyTextareaRef.current;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    }, 30);
  }, []);

  const handleQuoteComment = useCallback((comment, displayName) => {
    const quoted = formatBlockquoteSnippet(comment.konten || '');
    if (!quoted) return;
    const handle = deriveMentionHandle(displayName, comment.author_email);
    const header = handle ? `@${handle}\n` : '';
    const block = `${header}${quoted}\n\n`;

    setReplyTarget({
      id: comment.id,
      authorName: displayName,
      snippet:
        (comment.konten || '').length > 75
          ? `${comment.konten.slice(0, 75).trimEnd()}...`
          : comment.konten || '',
    });
    setReplyTab('write');
    setReplyText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${block}` : block));

    window.setTimeout(() => {
      const el = replyTextareaRef.current;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    }, 30);
  }, []);

  const handleSubmitReply = async (e) => {
    e?.preventDefault();
    if (sendingReplyRef.current || sendingReply) return;

    if (isGuest) {
      onClose();
      requireLogin?.('forum', 'Masuk untuk mengirim balasan.');
      return;
    }

    if (!replyText.trim()) {
      notifyAlert?.('Balasan tidak boleh kosong.', 'error');
      return;
    }

    sendingReplyRef.current = true;
    setSendingReply(true);

    try {
      const rawParentId = replyTarget?.id ?? null;
      const parentId =
        rawParentId !== null && !String(rawParentId).startsWith('temp-') ? rawParentId : null;
      const ok = await onAddComment(thread, replyText, parentId);
      if (ok && isMountedRef.current) {
        setReplyText('');
        setReplyTarget(null);
        setMentionState(null);
        setReplyTab('write');
        writeSessionReplyDraft(thread.id, '');
      }
    } finally {
      sendingReplyRef.current = false;
      if (isMountedRef.current) setSendingReply(false);
    }
  };

  const validEditPreviewLinks = useMemo(
    () =>
      editLinks
        .map((l) => l.trim())
        .filter((l) => l && validateThirdPartyMediaUrl(l).valid),
    [editLinks]
  );

  if (!thread || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={thread.judul}
      data-portal-modal="true"
      onMouseDown={(e) => {
        mouseDownOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const startedOnBackdrop = mouseDownOnBackdropRef.current;
        mouseDownOnBackdropRef.current = false;
        if (startedOnBackdrop && e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-[9995] bg-[#060A14]/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-5 animate-fade-in"
    >
      {/* Floating Highlight-to-Quote Button */}
      {selectionQuote && (
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            handleApplySelectionQuote();
          }}
          style={{
            position: 'fixed',
            top: `${selectionQuote.top}px`,
            left: `${selectionQuote.left}px`,
            zIndex: 10010,
          }}
          className="px-3 py-1.5 rounded-full bg-[#0A1326] hover:bg-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/70 text-xs font-extrabold inline-flex items-center gap-1.5 shadow-xl transition active:scale-95 cursor-pointer"
        >
          <Quote className="w-3.5 h-3.5 text-[#38BDF8]" />
          <span>Kutip</span>
        </button>
      )}

      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[92vh] bg-[#F8FBFF] rounded-2xl sm:rounded-3xl border border-[#B8CCE0] shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Top Navigation & Badges Bar */}
        <div className="px-4 sm:px-6 py-3 bg-white border-b border-[#D3E1F0] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <div className="inline-flex items-center rounded-xl bg-[#F3F7FC] border border-[#D3E1F0] p-0.5 shrink-0">
              <button
                type="button"
                onClick={onPrevThread}
                disabled={!hasPrevThread}
                aria-label="Thread sebelumnya"
                title="Thread sebelumnya (←)"
                className="p-1.5 rounded-lg text-[#0B1324] hover:bg-white disabled:opacity-35 disabled:pointer-events-none transition cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onNextThread}
                disabled={!hasNextThread}
                aria-label="Thread berikutnya"
                title="Thread berikutnya (→)"
                className="p-1.5 rounded-lg text-[#0B1324] hover:bg-white disabled:opacity-35 disabled:pointer-events-none transition cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <span
              className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border shrink-0 ${getKategoriStyle(
                thread.kategori
              )}`}
            >
              {getKategoriLabel(thread.kategori)}
            </span>

            <span className="text-[10.5px] font-extrabold bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-2 py-0.5 rounded-md shrink-0">
              SMT {thread.semester || 3}
            </span>

            <span className="text-[10.5px] font-bold bg-[#F3F7FC] text-[#334155] border border-[#D3E1F0] px-2 py-0.5 rounded-md truncate max-w-[150px] sm:max-w-[230px]">
              {thread.matkul || 'Umum'}
            </span>

            {thread.is_pinned && (
              <span className="inline-flex items-center gap-1 text-[10px] font-extrabold bg-[#0A1326] text-[#38BDF8] border border-[#38BDF8]/40 px-2 py-0.5 rounded-full shrink-0">
                <Pin className="w-2.5 h-2.5" />
                <span className="hidden sm:inline">Semat</span>
              </span>
            )}

            {thread.is_locked && (
              <span className="inline-flex items-center gap-1 text-[10px] font-extrabold bg-[#E8F0F8] text-[#475569] border border-[#CBD5E1] px-2 py-0.5 rounded-full shrink-0">
                <Lock className="w-2.5 h-2.5" />
                <span className="hidden sm:inline">Terkunci</span>
              </span>
            )}

            {(officialSolutionComment || topAgreedCommentId) && (
              <span className="inline-flex items-center gap-1 text-[10px] font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full shrink-0">
                <CheckCircle2 className="w-2.5 h-2.5" />
                <span className="hidden sm:inline">Terjawab</span>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup detail thread"
            className="p-2 rounded-xl bg-[#F3F7FC] hover:bg-[#0A1326] text-[#334155] hover:text-[#7DD3FC] border border-[#D3E1F0] transition cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div
          ref={scrollContainerRef}
          onScroll={() => {
            if (selectionQuote) setSelectionQuote(null);
          }}
          onMouseUp={evaluateTextSelection}
          onKeyUp={evaluateTextSelection}
          className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5"
        >
          <div ref={quotableAreaRef} className="space-y-5">
            {/* Kartu Utama Thread */}
            <section className="bg-white rounded-2xl border border-[#D3E1F0] p-4 sm:p-6 shadow-2xs space-y-4">
              {/* Author & Moderation Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#F1F5F9]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <SafeAvatar
                    src={authorInfo.avatarUrl}
                    alt={authorInfo.displayName}
                    className="w-9 h-9 rounded-full object-cover border border-[#D3E1F0] shrink-0 bg-white"
                    fallback={
                      <span className="w-9 h-9 rounded-full bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/40 text-xs font-extrabold inline-flex items-center justify-center shrink-0">
                        {getInitials(authorInfo.displayName)}
                      </span>
                    }
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs sm:text-sm font-extrabold text-[#0B1324] truncate">
                        {authorInfo.displayName}
                      </span>
                      <ContributorBadge
                        points={authorInfo.points}
                        email={thread.author_email}
                        showPoints
                        compact
                      />
                    </div>
                    <p className="text-[11px] text-[#64748B]">
                      {formatFullTimestamp(thread.created_at)} ({formatTimeShort(thread.created_at)})
                    </p>
                  </div>
                </div>

                {(canEditThread || isAdmin || canDeleteThread) && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canEditThread && !isEditingThread && (
                      <button
                        type="button"
                        onClick={handleStartEditThread}
                        className="px-2.5 py-1.5 rounded-xl bg-[#F3F7FC] hover:bg-[#E8F0F8] text-[#0B1324] border border-[#D3E1F0] text-xs font-bold inline-flex items-center gap-1 transition cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-[#0369A1]" />
                        <span>Edit</span>
                      </button>
                    )}

                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          aria-pressed={Boolean(thread.is_pinned)}
                          onClick={() => onTogglePin(thread)}
                          className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1 transition cursor-pointer ${
                            thread.is_pinned
                              ? 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/45'
                              : 'bg-[#F3F7FC] hover:bg-[#E8F0F8] text-[#334155] border-[#D3E1F0]'
                          }`}
                        >
                          <Pin className="w-3.5 h-3.5" />
                          <span>{thread.is_pinned ? 'Lepas Semat' : 'Sematkan'}</span>
                        </button>

                        <button
                          type="button"
                          aria-pressed={Boolean(thread.is_locked)}
                          onClick={() => onToggleLock(thread)}
                          className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1 transition cursor-pointer ${
                            thread.is_locked
                              ? 'bg-amber-50 text-amber-800 border-amber-300'
                              : 'bg-[#F3F7FC] hover:bg-[#E8F0F8] text-[#334155] border-[#D3E1F0]'
                          }`}
                        >
                          {thread.is_locked ? (
                            <>
                              <Unlock className="w-3.5 h-3.5" />
                              <span>Buka Kunci</span>
                            </>
                          ) : (
                            <>
                              <Lock className="w-3.5 h-3.5" />
                              <span>Kunci</span>
                            </>
                          )}
                        </button>
                      </>
                    )}

                    {canDeleteThread && (
                      <button
                        type="button"
                        onClick={() => onRequestDeleteThread(thread)}
                        className="px-2.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 text-xs font-bold inline-flex items-center gap-1 transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Hapus</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Konten Thread atau Form Edit Thread */}
              {isEditingThread ? (
                <form onSubmit={handleSaveThreadChanges} className="space-y-3">
                  <div className="relative">
                    <input
                      type="text"
                      maxLength={MAX_JUDUL_LENGTH}
                      value={editJudul}
                      aria-label="Judul thread"
                      onChange={(e) => setEditJudul(e.target.value)}
                      placeholder="Judul thread..."
                      className="w-full px-3.5 py-2.5 pr-16 bg-[#F3F7FC] focus:bg-white border border-[#B8CCE0] rounded-xl text-sm font-bold text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-semibold text-[#64748B] tabular-nums">
                      {editJudul.length}/{MAX_JUDUL_LENGTH}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleInsertEditSnippet('**', '**', 'teks tebal')}
                        className="px-2.5 py-1 rounded-lg bg-[#F3F7FC] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Bold className="w-3 h-3" />
                        <span>Tebal</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertEditSnippet('`', '`', 'kode')}
                        className="px-2.5 py-1 rounded-lg bg-[#F3F7FC] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Code className="w-3 h-3" />
                        <span>Kode</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertEditSnippet('\n> ', '', 'Kutipan')}
                        className="px-2.5 py-1 rounded-lg bg-[#F3F7FC] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#B8CCE0] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Quote className="w-3 h-3" />
                        <span>Kutipan</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="inline-flex p-0.5 rounded-lg bg-[#E8F0F8] border border-[#D3E1F0]">
                        <button
                          type="button"
                          aria-pressed={editComposerTab === 'write'}
                          onClick={() => setEditComposerTab('write')}
                          className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold cursor-pointer ${
                            editComposerTab === 'write'
                              ? 'bg-[#0A1326] text-[#7DD3FC]'
                              : 'text-[#334155]'
                          }`}
                        >
                          Tulis
                        </button>
                        <button
                          type="button"
                          aria-pressed={editComposerTab === 'preview'}
                          onClick={() => setEditComposerTab('preview')}
                          className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold inline-flex items-center gap-1 cursor-pointer ${
                            editComposerTab === 'preview'
                              ? 'bg-[#0A1326] text-[#7DD3FC]'
                              : 'text-[#334155]'
                          }`}
                        >
                          <Eye className="w-2.5 h-2.5" />
                          <span>Pratinjau</span>
                        </button>
                      </div>
                      <span className="text-[10px] font-semibold text-[#64748B] tabular-nums">
                        {editKonten.length}/{MAX_KONTEN_LENGTH}
                      </span>
                    </div>
                  </div>

                  {editComposerTab === 'preview' ? (
                    <div className="w-full min-h-[110px] p-3.5 bg-[#F3F7FC] border border-[#B8CCE0] rounded-xl text-sm text-[#334155] leading-relaxed whitespace-pre-line">
                      {editKonten.trim() ? (
                        <InlineFormattedSnippet text={editKonten} />
                      ) : (
                        <span className="text-xs text-[#64748B]">Kosong.</span>
                      )}
                    </div>
                  ) : (
                    <textarea
                      ref={editKontenRef}
                      rows="5"
                      maxLength={MAX_KONTEN_LENGTH}
                      value={editKonten}
                      aria-label="Konten thread"
                      onChange={(e) => setEditKonten(e.target.value)}
                      className="w-full p-3.5 bg-[#F3F7FC] focus:bg-white border border-[#B8CCE0] rounded-xl text-sm text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8]"
                    />
                  )}

                  {/* Edit Lampiran */}
                  <div className="p-3 bg-[#F3F7FC] rounded-xl border border-[#D3E1F0] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#0B1324] inline-flex items-center gap-1.5">
                        <UploadCloud className="w-3.5 h-3.5 text-[#0EA5E9]" />
                        <span>Lampiran (Maks {MAX_ATTACHMENTS})</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowEditUploadHelper((prev) => !prev)}
                        className="text-[11px] font-bold text-[#0369A1] bg-white border border-[#BAE6FD] px-2 py-0.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>{showEditUploadHelper ? 'Tutup Host' : 'Host Upload'}</span>
                      </button>
                    </div>

                    {showEditUploadHelper && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {UPLOAD_PLATFORMS.map((plat) => (
                          <a
                            key={plat.name}
                            href={plat.url}
                            target="_blank"
                            rel="noopener noreferrer nofollow"
                            className={`px-2 py-0.5 rounded-lg border text-[10.5px] font-bold inline-flex items-center gap-1 ${plat.badgeCls}`}
                          >
                            <span>{plat.name}</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        ))}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      {editLinks.map((lnk, idx) => {
                        const info = lnk.trim() ? parseMediaInfo(lnk) : null;
                        return (
                          <div key={`edit-lnk-${idx}`} className="flex items-center gap-1.5">
                            <div className="relative flex-1">
                              <input
                                type="url"
                                value={lnk}
                                aria-label={`Link lampiran ${idx + 1}`}
                                onChange={(e) =>
                                  setEditLinks((prev) =>
                                    prev.map((item, i) => (i === idx ? e.target.value : item))
                                  )
                                }
                                placeholder={`Link lampiran #${idx + 1}...`}
                                className="w-full px-3 py-1.5 pr-20 bg-white border border-[#B8CCE0] rounded-xl text-xs text-[#0B1324]"
                              />
                              {info && (
                                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded bg-[#0A1326] text-[#7DD3FC]">
                                  {info.platformLabel}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              aria-label="Hapus link lampiran"
                              onClick={() =>
                                setEditLinks((prev) =>
                                  prev.length <= 1 ? [''] : prev.filter((_, i) => i !== idx)
                                )
                              }
                              className="p-1.5 rounded-lg bg-white hover:bg-rose-50 text-[#64748B] hover:text-rose-600 border border-[#D3E1F0] cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {editLinks.length < MAX_ATTACHMENTS && (
                      <button
                        type="button"
                        onClick={() => setEditLinks((prev) => [...prev, ''])}
                        className="text-[11px] font-bold text-[#0369A1] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        <span>
                          Tambah Link ({editLinks.length}/{MAX_ATTACHMENTS})
                        </span>
                      </button>
                    )}

                    {validEditPreviewLinks.length > 0 && (
                      <MediaGallery
                        rawLinkLampiran={validEditPreviewLinks}
                        isPreview
                        onOpenLightbox={onOpenLightbox}
                      />
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setIsEditingThread(false)}
                      disabled={savingThreadEdit}
                      className="px-3.5 py-2 rounded-xl bg-[#E8F0F8] hover:bg-[#D3E1F0] text-[#334155] text-xs font-bold cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={savingThreadEdit}
                      className="px-4 py-2 rounded-xl bg-[#0A1326] hover:bg-[#111E38] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{savingThreadEdit ? 'Menyimpan...' : 'Simpan'}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-3">
                  <h2 className="text-lg sm:text-xl font-extrabold text-[#0B1324] leading-snug">
                    {thread.judul}
                  </h2>

                  <div
                    data-quotable-author={authorInfo.displayName}
                    className="text-sm text-[#1E293B] leading-relaxed whitespace-pre-line break-words select-text"
                  >
                    <FormattedText text={thread.konten} maxChars={10000} />
                  </div>

                  {thread.link_lampiran && (
                    <MediaGallery
                      rawLinkLampiran={thread.link_lampiran}
                      isPreview={false}
                      onOpenLightbox={onOpenLightbox}
                    />
                  )}
                </div>
              )}

              {/* Bar Upvote, Reaksi Emoji Cepat, Bookmark & Bagikan */}
              <div className="pt-3.5 border-t border-[#E8F0F8] flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={isUpvoted}
                    onClick={(e) => onToggleUpvote(e, thread)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border transition active:scale-[0.97] cursor-pointer ${
                      isUpvoted
                        ? 'bg-gradient-to-r from-[#0A1326] to-[#111E38] text-[#7DD3FC] border-[#38BDF8]/50'
                        : 'bg-[#F3F7FC] hover:bg-[#E8F0F8] text-[#0B1324] border-[#D3E1F0]'
                    }`}
                  >
                    <Flame
                      className={`w-3.5 h-3.5 ${isUpvoted ? 'fill-[#38BDF8] text-[#38BDF8]' : ''}`}
                    />
                    <span className="tabular-nums">{upvoteList.length}</span>
                  </button>

                  {/* Reaksi Cepat */}
                  <div className="flex flex-wrap items-center gap-1">
                    {REACTION_ITEMS.map((item) => {
                      const list = Array.isArray(reactionsMap?.[item.key])
                        ? reactionsMap[item.key]
                        : [];
                      const active =
                        !isGuest &&
                        Boolean(normalizedUserEmail) &&
                        list.some((em) => normalizeEmail(em) === normalizedUserEmail);

                      return (
                        <button
                          key={item.key}
                          type="button"
                          aria-pressed={active}
                          aria-label={item.label}
                          title={item.label}
                          onClick={() => onToggleReaction(thread.id, item.key)}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-xl text-xs font-bold border transition active:scale-[0.95] cursor-pointer ${
                            active
                              ? 'bg-[#F0F9FF] text-[#0369A1] border-[#38BDF8]'
                              : 'bg-white hover:bg-[#F3F7FC] text-[#334155] border-[#D3E1F0]'
                          }`}
                        >
                          <span>{item.emoji}</span>
                          {list.length > 0 && (
                            <span className="text-[11px] tabular-nums">{list.length}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={Boolean(isBookmarked)}
                    onClick={(e) => onToggleBookmark(e, thread.id)}
                    className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 transition cursor-pointer ${
                      isBookmarked
                        ? 'bg-[#F0F9FF] text-[#0369A1] border-[#38BDF8]'
                        : 'bg-[#F3F7FC] hover:bg-[#E8F0F8] text-[#334155] border-[#D3E1F0]'
                    }`}
                  >
                    <Bookmark className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-[#0EA5E9]' : ''}`} />
                    <span>{isBookmarked ? 'Tersimpan' : 'Simpan'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => onShareThreadInfo(e, thread)}
                    className="px-2.5 py-1.5 rounded-xl bg-[#F3F7FC] hover:bg-[#E8F0F8] text-[#334155] hover:text-[#0B1324] border border-[#D3E1F0] text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Salin Link</span>
                  </button>
                </div>
              </div>
            </section>

            {/* Sorotan Solusi Resmi (Jika Ada) */}
            {officialSolutionComment && (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-300 p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <div className="p-1.5 rounded-xl bg-emerald-600 text-white shrink-0 mt-0.5">
                    <ShieldCheck className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-extrabold text-emerald-900">
                      Solusi Resmi •{' '}
                      {
                        resolveAuthorProfile(
                          officialSolutionComment.author_email,
                          officialSolutionComment.author_name
                        ).displayName
                      }
                    </p>
                    <p className="text-xs text-emerald-800 line-clamp-2 mt-0.5">
                      <InlineFormattedSnippet text={officialSolutionComment.konten} />
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const el = document.getElementById(
                      `comment-node-${officialSolutionComment.id}`
                    );
                    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                  className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shrink-0 cursor-pointer transition"
                >
                  Lihat Jawaban
                </button>
              </div>
            )}

            {/* Bagian Diskusi & Daftar Komentar */}
            <section className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-[#0369A1]" />
                  <h3 className="text-sm font-extrabold text-[#0B1324] tabular-nums">
                    Diskusi ({comments.length})
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {agreedOrSolvedCount > 0 && (
                    <button
                      type="button"
                      aria-pressed={onlyAgreedComments}
                      onClick={() => setOnlyAgreedComments((prev) => !prev)}
                      className={`px-2.5 py-1 rounded-xl text-[11px] font-bold border transition cursor-pointer tabular-nums ${
                        onlyAgreedComments
                          ? 'bg-[#0A1326] text-[#7DD3FC] border-[#38BDF8]/45'
                          : 'bg-white text-[#334155] border-[#D3E1F0] hover:bg-[#F3F7FC]'
                      }`}
                    >
                      Disetujui ({agreedOrSolvedCount})
                    </button>
                  )}

                  <div className="inline-flex items-center gap-1 bg-white border border-[#D3E1F0] rounded-xl px-2 py-1">
                    <ArrowDownUp className="w-3 h-3 text-[#64748B]" />
                    <select
                      value={commentSort}
                      onChange={(e) => setCommentSort(e.target.value)}
                      aria-label="Urutkan balasan"
                      className="text-[11px] font-bold text-[#0B1324] bg-transparent focus:outline-none cursor-pointer"
                    >
                      <option value="terbaik">Terbaik</option>
                      <option value="terlama">Terlama</option>
                      <option value="terbaru">Terbaru</option>
                    </select>
                  </div>
                </div>
              </div>

              {commentTree.length === 0 ? (
                <div className="rounded-2xl bg-white border border-dashed border-[#B8CCE0] p-7 text-center">
                  <p className="text-xs font-semibold text-[#64748B]">
                    {onlyAgreedComments
                      ? 'Belum ada jawaban yang disetujui.'
                      : 'Belum ada balasan.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {commentTree.map((rootNode) => (
                    <CommentNode
                      key={rootNode.id}
                      node={rootNode}
                      depth={0}
                      thread={thread}
                      isGuest={isGuest}
                      normalizedUserEmail={normalizedUserEmail}
                      isAdmin={isAdmin}
                      solutionCommentId={solutionCommentId}
                      topAgreedCommentId={topAgreedCommentId}
                      localAgrees={localAgrees}
                      votingThreadId={votingThreadId}
                      editingCommentId={editingCommentId}
                      editingCommentText={editingCommentText}
                      savingCommentEdit={savingCommentEdit}
                      resolveAuthorProfile={resolveAuthorProfile}
                      onStartEditComment={handleStartEditComment}
                      onChangeEditCommentText={setEditingCommentText}
                      onCancelEditComment={handleCancelEditComment}
                      onConfirmEditComment={handleConfirmEditComment}
                      onRequestDeleteComment={onRequestDeleteComment}
                      onToggleAgree={onToggleAgree}
                      onToggleSolution={onToggleSolution}
                      onReplyToComment={handleReplyToComment}
                      onQuoteComment={handleQuoteComment}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>

        {/* Footer Composer Balasan & Realtime Typing Indicator */}
        <div className="px-4 sm:px-6 py-3.5 bg-white border-t border-[#D3E1F0] shrink-0 space-y-2.5">
          {typingNamesList.length > 0 && (
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#0369A1] animate-fade-in">
              <Sparkles className="w-3.5 h-3.5 text-[#0EA5E9] animate-pulse" />
              <span>
                {typingNamesList.length === 1
                  ? `${typingNamesList[0]} sedang mengetik...`
                  : `${typingNamesList.slice(0, 2).join(', ')} sedang mengetik...`}
              </span>
            </div>
          )}

          {isGuest ? (
            <div className="flex items-center justify-between gap-3 bg-[#F3F7FC] border border-[#D3E1F0] rounded-2xl px-4 py-2.5">
              <span className="text-xs font-semibold text-[#334155]">
                Masuk untuk ikut berdiskusi.
              </span>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  requireLogin?.('forum', 'Masuk untuk membalas thread.');
                }}
                className="px-3.5 py-1.5 rounded-xl bg-[#0A1326] text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold shrink-0 cursor-pointer"
              >
                Masuk
              </button>
            </div>
          ) : thread.is_locked && !isAdmin ? (
            <div className="flex items-center gap-2 bg-[#F3F7FC] border border-[#D3E1F0] rounded-2xl px-4 py-2.5 text-xs font-bold text-[#64748B]">
              <Lock className="w-4 h-4 shrink-0" />
              <span>Thread dikunci moderator.</span>
            </div>
          ) : (
            <form onSubmit={handleSubmitReply} className="space-y-2">
              {replyTarget && (
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[#F0F9FF] border border-[#BAE6FD] text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CornerDownRight className="w-3.5 h-3.5 text-[#0369A1] shrink-0" />
                    <span className="font-extrabold text-[#0369A1] shrink-0">
                      Membalas {replyTarget.authorName}:
                    </span>
                    <span className="text-[#475569] truncate">"{replyTarget.snippet}"</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyTarget(null)}
                    aria-label="Batalkan target balasan"
                    className="p-0.5 rounded text-[#64748B] hover:text-[#0B1324] cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Toolbar Formatting & Switch Tulis/Pratinjau */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleInsertReplySnippet('**', '**', 'teks tebal')}
                    className="px-2 py-1 rounded-lg bg-[#F3F7FC] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#D3E1F0] text-[11px] font-bold inline-flex items-center gap-1 transition cursor-pointer"
                  >
                    <Bold className="w-3 h-3" />
                    <span className="hidden sm:inline">Tebal</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertReplySnippet('`', '`', 'kode')}
                    className="px-2 py-1 rounded-lg bg-[#F3F7FC] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#D3E1F0] text-[11px] font-bold inline-flex items-center gap-1 transition cursor-pointer"
                  >
                    <Code className="w-3 h-3" />
                    <span className="hidden sm:inline">Kode</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertReplySnippet('\n> ', '', 'Kutipan')}
                    className="px-2 py-1 rounded-lg bg-[#F3F7FC] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#D3E1F0] text-[11px] font-bold inline-flex items-center gap-1 transition cursor-pointer"
                  >
                    <Quote className="w-3 h-3" />
                    <span className="hidden sm:inline">Kutipan</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertReplySnippet('@', '', '')}
                    className="px-2 py-1 rounded-lg bg-[#F3F7FC] hover:bg-[#0A1326] text-[#0B1324] hover:text-[#7DD3FC] border border-[#D3E1F0] text-[11px] font-bold transition cursor-pointer"
                  >
                    @Mention
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <div className="inline-flex p-0.5 rounded-lg bg-[#E8F0F8] border border-[#D3E1F0]">
                    <button
                      type="button"
                      aria-pressed={replyTab === 'write'}
                      onClick={() => setReplyTab('write')}
                      className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold transition cursor-pointer ${
                        replyTab === 'write'
                          ? 'bg-[#0A1326] text-[#7DD3FC]'
                          : 'text-[#334155]'
                      }`}
                    >
                      Tulis
                    </button>
                    <button
                      type="button"
                      aria-pressed={replyTab === 'preview'}
                      onClick={() => setReplyTab('preview')}
                      className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold inline-flex items-center gap-1 transition cursor-pointer ${
                        replyTab === 'preview'
                          ? 'bg-[#0A1326] text-[#7DD3FC]'
                          : 'text-[#334155]'
                      }`}
                    >
                      <Eye className="w-2.5 h-2.5" />
                      <span>Pratinjau</span>
                    </button>
                  </div>

                  <span className="text-[10px] font-semibold text-[#64748B] tabular-nums">
                    {replyText.length}/{MAX_COMMENT_LENGTH}
                  </span>
                </div>
              </div>

              {/* Popup Autocomplete @Mention */}
              {mentionState && filteredMentions.length > 0 && replyTab === 'write' && (
                <div className="bg-white border border-[#B8CCE0] rounded-xl shadow-lg overflow-hidden animate-fade-in">
                  <div className="px-3 py-1 bg-[#E8F0F8] border-b border-[#D3E1F0] flex items-center justify-between text-[10px] font-bold text-[#334155]">
                    <span>Mention</span>
                    <span>↑↓ • Enter</span>
                  </div>
                  <div className="max-h-36 overflow-y-auto divide-y divide-[#F1F5F9]">
                    {filteredMentions.map((cand, idx) => {
                      const active = idx === mentionActiveIdx;
                      return (
                        <button
                          key={cand.handle}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleSelectReplyMention(cand);
                          }}
                          className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 transition cursor-pointer ${
                            active ? 'bg-[#F0F9FF]' : 'hover:bg-[#F3F7FC]'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <SafeAvatar
                              src={cand.avatarUrl}
                              alt={cand.label}
                              className="w-5 h-5 rounded-full object-cover border border-[#D3E1F0] shrink-0 bg-white"
                              fallback={
                                <span className="w-5 h-5 rounded-full bg-[#0A1326] text-[#7DD3FC] text-[9px] font-extrabold inline-flex items-center justify-center shrink-0">
                                  {getInitials(cand.label)}
                                </span>
                              }
                            />
                            <span className="text-xs font-extrabold text-[#0B1324] truncate">
                              {cand.label}
                            </span>
                          </div>
                          <span className="text-[11px] font-bold text-[#0369A1] bg-[#F0F9FF] border border-[#BAE6FD] px-1.5 py-0.2 rounded-md shrink-0">
                            @{cand.handle}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex items-end gap-2">
                {replyTab === 'preview' ? (
                  <div className="flex-1 min-h-[54px] max-h-32 overflow-y-auto p-3 bg-[#F3F7FC] border border-[#B8CCE0] rounded-2xl text-xs sm:text-sm text-[#334155] whitespace-pre-line">
                    {replyText.trim() ? (
                      <InlineFormattedSnippet text={replyText} />
                    ) : (
                      <span className="text-xs text-[#64748B]">Kosong.</span>
                    )}
                  </div>
                ) : (
                  <textarea
                    ref={replyTextareaRef}
                    rows="2"
                    maxLength={MAX_COMMENT_LENGTH}
                    value={replyText}
                    aria-label="Tulis balasan"
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setReplyText(nextVal);
                      broadcastTypingSignal();
                      evaluateReplyMentionTrigger(
                        nextVal,
                        e.target.selectionStart ?? nextVal.length
                      );
                    }}
                    onClick={(e) => {
                      evaluateReplyMentionTrigger(
                        e.currentTarget.value,
                        e.currentTarget.selectionStart ?? 0
                      );
                    }}
                    onKeyUp={(e) => {
                      if (
                        ['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)
                      ) {
                        return;
                      }
                      evaluateReplyMentionTrigger(
                        e.currentTarget.value,
                        e.currentTarget.selectionStart ?? 0
                      );
                    }}
                    onKeyDown={(e) => {
                      if (mentionState && filteredMentions.length > 0) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setMentionActiveIdx((prev) => (prev + 1) % filteredMentions.length);
                          return;
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setMentionActiveIdx(
                            (prev) =>
                              (prev - 1 + filteredMentions.length) % filteredMentions.length
                          );
                          return;
                        }
                        if (e.key === 'Enter' || e.key === 'Tab') {
                          e.preventDefault();
                          handleSelectReplyMention(filteredMentions[mentionActiveIdx]);
                          return;
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setMentionState(null);
                          return;
                        }
                      }

                      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                        e.preventDefault();
                        handleSubmitReply(e);
                      }
                    }}
                    placeholder={
                      replyTarget
                        ? `Balas ${replyTarget.authorName}... (Ctrl+Enter kirim)`
                        : 'Tulis balasan... (@mention, Ctrl+Enter kirim)'
                    }
                    className="flex-1 p-3 bg-[#F3F7FC] focus:bg-white border border-[#B8CCE0] rounded-2xl text-xs sm:text-sm text-[#0B1324] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/35 focus:border-[#38BDF8] resize-none"
                  />
                )}

                <button
                  type="submit"
                  disabled={sendingReply || !replyText.trim()}
                  className="px-4 py-3 rounded-2xl bg-gradient-to-r from-[#0A1326] to-[#111E38] hover:from-[#111E38] hover:to-[#1E3A8A] disabled:opacity-50 text-[#7DD3FC] border border-[#38BDF8]/45 text-xs font-extrabold inline-flex items-center gap-1.5 shadow-xs transition active:scale-[0.98] cursor-pointer shrink-0"
                >
                  <Send className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>{sendingReply ? 'Kirim...' : 'Kirim'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}