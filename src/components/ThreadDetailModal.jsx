import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import SafeAvatar from './SafeAvatar';
import ContributorBadge from './ContributorBadge';
import { normalizeEmail, sanitizePlainText } from '../utils/portalUtils';
import { getActiveMentionQuery } from '../utils/mentionHelper';
import {
  FormattedText,
  InlineFormattedSnippet,
  MAX_ATTACHMENTS,
  MediaGallery,
  UPLOAD_PLATFORMS,
  formatFullTimestamp,
  formatTimeAgo,
  getInitials,
  getKategoriShortLabel,
  getKategoriStyle,
  normalizeAgreeEmails,
  parseAttachmentLinks,
  parseMediaInfo,
  validateThirdPartyMediaUrl,
} from '../utils/forumHelpers';
import {
  AlertCircle,
  ArrowBigUp,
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
  EyeOff,
  Link2,
  Loader2,
  Lock,
  MessageSquare,
  Paperclip,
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
const STRICT_MODE_JOIN_DELAY_MS = 60;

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

function isAnonymousDisplayLabel(label) {
  const lower = String(label || '').trim().toLowerCase();
  return lower === 'mahasiswa anonim' || lower === 'anonim (anda)' || lower === 'anonim';
}

function deriveMentionHandle(displayName, email, isAnonymous = false) {
  if (isAnonymous || isAnonymousDisplayLabel(displayName)) return '';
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
  isLastSibling = true,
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

  const isCommentAnonymous = Boolean(node.is_anonymous);
  const commentAuthorEmail = normalizeEmail(node.author_email);
  const threadAuthorEmail = normalizeEmail(thread.author_email);
  const isThreadOwner = Boolean(threadAuthorEmail) && threadAuthorEmail === normalizedUserEmail;
  const isCommentOwner = Boolean(commentAuthorEmail) && commentAuthorEmail === normalizedUserEmail;
  const isThreadCreator = Boolean(commentAuthorEmail) && commentAuthorEmail === threadAuthorEmail;
  // Jangan bocorkan identitas pembuat thread non-anonim yang memilih membalas secara anonim
  const showOpBadge = isThreadCreator && (!isCommentAnonymous || Boolean(thread.is_anonymous));

  const authorInfo = resolveAuthorProfile(node.author_email, node.author_name, {
    isAnonymous: isCommentAnonymous,
  });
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

  const hasVisibleChildren = node.children.length > 0 && !collapsed;
  const showVerticalConnector = hasVisibleChildren || (depth > 0 && !isLastSibling);
  const avatarSizeCls = depth === 0 ? 'w-8 h-8 text-[11px]' : 'w-7 h-7 text-[10px]';
  const connectorColorCls = isOfficialSolution
    ? 'bg-emerald-500/55'
    : 'bg-[var(--border-strong)]/80';

  const nextDepth = Math.min(depth + 1, MAX_VISUAL_NEST_DEPTH);

  return (
    <div id={`comment-node-${node.id}`} className="relative">
      <div className="flex items-stretch gap-2.5 sm:gap-3">
        {/* Kolom Kiri: Avatar + Garis Vertikal Konektor (Threads / Reddit Style) */}
        <div className="flex flex-col items-center shrink-0">
          {isCommentAnonymous ? (
            <span
              title={authorInfo.displayName}
              className={`${avatarSizeCls} rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center shrink-0 mt-0.5`}
            >
              <EyeOff className={depth === 0 ? 'w-3.5 h-3.5' : 'w-3 h-3'} />
            </span>
          ) : (
            <SafeAvatar
              src={authorInfo.avatarUrl}
              alt={authorInfo.displayName}
              className={`${avatarSizeCls} rounded-full object-cover border border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0 mt-0.5`}
              fallback={
                <span
                  className={`${avatarSizeCls} rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#38BDF8]/35 font-extrabold inline-flex items-center justify-center shrink-0 mt-0.5`}
                >
                  {getInitials(authorInfo.displayName)}
                </span>
              }
            />
          )}
          {showVerticalConnector && (
            <div
              aria-hidden="true"
              className={`w-[2px] flex-1 min-h-[18px] mt-1.5 rounded-full ${connectorColorCls}`}
            />
          )}
        </div>

        {/* Kolom Kanan: Kartu Komentar & Balasan */}
        <div className={`flex-1 min-w-0 ${hasVisibleChildren ? 'pb-2.5' : 'pb-1'}`}>
          <div
            className={`rounded-2xl p-3 sm:p-3.5 border transition-colors duration-200 ${
              isOfficialSolution
                ? 'bg-emerald-500/[0.07] dark:bg-emerald-500/[0.12] border-emerald-500/45 ring-1 ring-emerald-500/20'
                : isTopAgreed
                ? 'bg-[var(--accent-royal-soft)]/50 border-[var(--accent-royal-border)]'
                : 'surface-subcard hover:border-[var(--border-strong)]'
            }`}
          >
            {/* Header Komentar Ringkas */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1.5">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span className="text-xs font-extrabold text-[var(--text-primary)] truncate max-w-[155px] sm:max-w-[220px]">
                  {authorInfo.displayName}
                </span>

                {isCommentAnonymous && isAdmin && authorInfo.realName && (
                  <span
                    title={`Identitas asli (Moderasi Admin): ${authorInfo.realName}`}
                    className="badge-danger inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0"
                  >
                    <ShieldCheck className="w-2.5 h-2.5" />
                    <span className="truncate max-w-[100px]">{authorInfo.realName}</span>
                  </span>
                )}

                {showOpBadge && (
                  <span className="badge-info text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full">
                    OP
                  </span>
                )}

                {!isCommentAnonymous && (
                  <ContributorBadge
                    points={authorInfo.points}
                    email={node.author_email}
                    isAnonymous={isCommentAnonymous}
                    compact
                  />
                )}

                {isOfficialSolution && (
                  <span className="badge-success inline-flex items-center gap-0.5 text-[10px] font-extrabold px-1.5 py-0.2 rounded-full">
                    <CheckCircle2 className="w-2.5 h-2.5" />
                    <span>Jawaban Terpilih</span>
                  </span>
                )}

                {isTopAgreed && (
                  <span className="badge-info inline-flex items-center gap-0.5 text-[10px] font-extrabold px-1.5 py-0.2 rounded-full">
                    <Award className="w-2.5 h-2.5" />
                    <span>Teratas</span>
                  </span>
                )}

                {node.isOrphan && (
                  <span className="text-[10px] font-semibold text-[var(--text-muted)] bg-[var(--bg-muted)] px-1.5 py-0.2 rounded-full">
                    Lanjutan
                  </span>
                )}
              </div>

              <span
                title={formatFullTimestamp(node.created_at)}
                className="text-[11px] text-[var(--text-muted)] shrink-0"
              >
                {isTemp ? 'Mengirim...' : formatTimeAgo(node.created_at)}
              </span>
            </div>

            {/* Konten atau Form Edit */}
            {isEditingThis ? (
              <div className="space-y-2 my-1.5">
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
                  className="w-full p-2.5 bg-[var(--bg-surface)] border border-[var(--accent-royal)] rounded-xl text-xs sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 transition-colors duration-200"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold text-[var(--text-muted)] tabular-nums">
                    {editingCommentText.length}/{MAX_COMMENT_LENGTH}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={onCancelEditComment}
                      disabled={savingCommentEdit}
                      className="btn-ghost px-2.5 py-1 text-xs"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      onClick={() => onConfirmEditComment(node)}
                      disabled={savingCommentEdit}
                      className="btn-success px-3 py-1 text-xs"
                    >
                      {savingCommentEdit ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Check className="w-3 h-3" />
                      )}
                      <span>{savingCommentEdit ? 'Menyimpan...' : 'Simpan'}</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div
                data-quotable-author={isCommentAnonymous ? 'Mahasiswa Anonim' : authorInfo.displayName}
                className="text-[13px] sm:text-[13.5px] text-[var(--text-primary)] leading-relaxed whitespace-pre-line break-words select-text"
              >
                <FormattedText text={node.konten} maxChars={1600} />
              </div>
            )}

            {/* Bar Aksi Komentar */}
            {!isEditingThis && (
              <div className="mt-2 pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={hasAgreed}
                    disabled={isTemp || votingThreadId === thread.id}
                    onClick={(e) => onToggleAgree(e, node, thread)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold transition-colors duration-200 active:scale-95 cursor-pointer disabled:opacity-50 ${
                      hasAgreed
                        ? 'bg-[var(--accent-royal)] text-white shadow-2xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
                    }`}
                  >
                    <ThumbsUp className={`w-3 h-3 ${hasAgreed ? 'fill-current' : ''}`} />
                    <span>Setuju</span>
                    {agreeEmails.length > 0 && (
                      <span className="tabular-nums opacity-90">{agreeEmails.length}</span>
                    )}
                  </button>

                  {canReply && (
                    <button
                      type="button"
                      onClick={() => onReplyToComment(node, authorInfo.displayName)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-bold text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] transition-colors duration-200 active:scale-95 cursor-pointer"
                    >
                      <Reply className="w-3 h-3" />
                      <span>Balas</span>
                    </button>
                  )}

                  {canReply && (
                    <button
                      type="button"
                      onClick={() => onQuoteComment(node, authorInfo.displayName)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-bold text-[var(--text-muted)] hover:text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-200 active:scale-95 cursor-pointer"
                    >
                      <Quote className="w-3 h-3" />
                      <span>Kutip</span>
                    </button>
                  )}

                  {canMarkSolution && (
                    <button
                      type="button"
                      aria-pressed={isOfficialSolution}
                      onClick={() => onToggleSolution(thread.id, node.id)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold transition-colors duration-200 active:scale-95 cursor-pointer ${
                        isOfficialSolution
                          ? 'btn-success'
                          : 'text-[var(--text-muted)] hover:text-[#059669] dark:hover:text-[#34D399] hover:bg-emerald-500/12'
                      }`}
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      <span>{isOfficialSolution ? 'Lepas' : 'Tandai Terjawab'}</span>
                    </button>
                  )}
                </div>

                {canEditOrDelete && (
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => onStartEditComment(node)}
                      aria-label="Edit balasan"
                      className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[#D97706] dark:hover:text-[#FBBF24] hover:bg-amber-500/12 flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRequestDeleteComment(node)}
                      aria-label="Hapus balasan"
                      className="w-7 h-7 rounded-full text-[var(--text-muted)] hover:text-[#E11D48] dark:hover:text-[#FB7185] hover:bg-rose-500/12 flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Toggle & Sub-tree Balasan */}
          {node.children.length > 0 && (
            <div className="mt-2 space-y-2">
              <button
                type="button"
                aria-expanded={!collapsed}
                onClick={() => setCollapsed((prev) => !prev)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--accent-royal)] hover:underline px-2 py-0.5 rounded-lg hover:bg-[var(--accent-royal-soft)] transition-colors duration-200 cursor-pointer"
              >
                {collapsed ? (
                  <>
                    <ChevronDown className="w-3.5 h-3.5" />
                    <span>Lihat {node.children.length} balasan</span>
                  </>
                ) : (
                  <>
                    <ChevronUp className="w-3.5 h-3.5" />
                    <span>Sembunyikan ({node.children.length})</span>
                  </>
                )}
              </button>

              {!collapsed && (
                <div className="space-y-2">
                  {node.children.map((childNode, idx) => (
                    <CommentNode
                      key={childNode.id}
                      node={childNode}
                      depth={nextDepth}
                      isLastSibling={idx === node.children.length - 1}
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
      </div>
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
  const isThreadAnonymous = Boolean(thread?.is_anonymous);
  const isThreadMentionOnly = Boolean(thread?.is_mention_only);
  const threadAuthorEmail = normalizeEmail(thread?.author_email);
  const isThreadOwner =
    !isGuest && Boolean(threadAuthorEmail) && threadAuthorEmail === normalizedUserEmail;
  const canEditThread = !isGuest && (isAdmin || isThreadOwner);
  const canDeleteThread = !isGuest && (isAdmin || isThreadOwner);

  // State Edit Thread
  const [isEditingThread, setIsEditingThread] = useState(false);
  const [editJudul, setEditJudul] = useState('');
  const [editKonten, setEditKonten] = useState('');
  const [editLinks, setEditLinks] = useState([]);
  const [editLinkInput, setEditLinkInput] = useState('');
  const [editingEditLinkIdx, setEditingEditLinkIdx] = useState(null);
  const [editComposerTab, setEditComposerTab] = useState('write');
  const [showEditUploadHelper, setShowEditUploadHelper] = useState(false);
  const [savingThreadEdit, setSavingThreadEdit] = useState(false);

  // State Komentar & Urutan
  const [commentSort, setCommentSort] = useState('terbaik');
  const [onlyAgreedComments, setOnlyAgreedComments] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState(null);
  const [editingCommentText, setEditingCommentText] = useState('');
  const [savingCommentEdit, setSavingCommentEdit] = useState(false);

  // State Form Balasan Baru (termasuk Mode Anonim)
  const [replyText, setReplyText] = useState(() => readSessionReplyDraft(threadId));
  const [replyTab, setReplyTab] = useState('write');
  const [replyTarget, setReplyTarget] = useState(null);
  const [isAnonymousReply, setIsAnonymousReply] = useState(false);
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
  const editLinkInputRef = useRef(null);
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

  // Kunci scroll halaman latar saat modal aktif tanpa merusak modal lain
  useEffect(() => {
    if (isGuest || typeof document === 'undefined') return undefined;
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
  }, [isGuest]);

  // Reset state lokal saat berpindah thread lewat Prev / Next
  useEffect(() => {
    setIsEditingThread(false);
    setEditComposerTab('write');
    setShowEditUploadHelper(false);
    setEditLinkInput('');
    setEditingEditLinkIdx(null);
    setEditingCommentId(null);
    setEditingCommentText('');
    setReplyTarget(null);
    setIsAnonymousReply(false);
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
    if (isGuest) return;
    writeSessionReplyDraft(threadId, replyText);
  }, [isGuest, threadId, replyText]);

  // Validasi real-time URL lampiran saat Edit Thread
  const editLinkValidation = useMemo(() => {
    const trimmed = editLinkInput.trim();
    if (!trimmed) return { empty: true, valid: true, url: null, info: null, error: '' };
    const check = validateThirdPartyMediaUrl(trimmed);
    if (!check.valid) {
      return { empty: false, valid: false, url: null, info: null, error: check.error };
    }
    const duplicate = editLinks.some(
      (existing, idx) => idx !== editingEditLinkIdx && existing === check.url
    );
    if (duplicate) {
      return {
        empty: false,
        valid: false,
        url: check.url,
        info: null,
        error: 'Link sudah ada.',
      };
    }
    return {
      empty: false,
      valid: true,
      url: check.url,
      info: parseMediaInfo(check.url),
      error: '',
    };
  }, [editLinkInput, editLinks, editingEditLinkIdx]);

  // Supabase Realtime Broadcast untuk indikator sedang mengetik (jeda 60ms StrictMode guard)
  useEffect(() => {
    if (isGuest || !threadId || !isSupabaseConfigured) return undefined;

    let cancelled = false;
    let channel = null;

    const joinTimer = window.setTimeout(() => {
      if (cancelled || !isMountedRef.current) return;
      channel = supabase.channel(`forum-typing-${threadId}`, {
        config: { broadcast: { self: false } },
      });

      channel
        .on('broadcast', { event: 'typing' }, ({ payload }) => {
          if (cancelled || !isMountedRef.current || !payload || typeof payload !== 'object') return;
          const senderEmail = normalizeEmail(payload.email);
          if (!senderEmail || senderEmail === normalizedUserEmail) return;

          const cleanName = payload.isAnonymous
            ? 'Mahasiswa Anonim'
            : sanitizeModalInput(payload.name || senderEmail.split('@')[0], 40, false);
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
    }, STRICT_MODE_JOIN_DELAY_MS);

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
      cancelled = true;
      window.clearTimeout(joinTimer);
      window.clearInterval(cleanupInterval);
      if (typingChannelRef.current === channel) {
        typingChannelRef.current = null;
      }
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [isGuest, threadId, normalizedUserEmail]);

  const broadcastTypingSignal = useCallback(() => {
    if (isGuest || !normalizedUserEmail || !typingChannelRef.current || !isSupabaseConfigured) {
      return;
    }
    const now = Date.now();
    if (now - lastTypingSentAtRef.current < TYPING_THROTTLE_MS) return;
    lastTypingSentAtRef.current = now;

    const safeName = isAnonymousReply
      ? 'Mahasiswa Anonim'
      : sanitizeModalInput(currentUserName || userEmail?.split('@')[0] || 'Anggota', 40, false);

    typingChannelRef.current
      .send({
        type: 'broadcast',
        event: 'typing',
        payload: {
          email: normalizedUserEmail,
          name: safeName,
          isAnonymous: Boolean(isAnonymousReply),
          ts: now,
        },
      })
      .catch(() => {});
  }, [isGuest, normalizedUserEmail, isAnonymousReply, currentUserName, userEmail]);

  // Pintasan keyboard modal: Escape & Navigasi Prev/Next
  useEffect(() => {
    if (isGuest) return undefined;
    const handleKeyDown = (e) => {
      if (document.querySelector('[data-confirm-modal="true"], [data-forum-lightbox="true"]')) {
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
    isGuest,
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

    const handle = deriveMentionHandle(selectionQuote.authorName, '', false);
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
    () =>
      resolveAuthorProfile(thread?.author_email, thread?.author_name, {
        isAnonymous: isThreadAnonymous,
      }),
    [resolveAuthorProfile, thread?.author_email, thread?.author_name, isThreadAnonymous]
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

  const officialSolutionAuthor = useMemo(() => {
    if (!officialSolutionComment) return null;
    return resolveAuthorProfile(
      officialSolutionComment.author_email,
      officialSolutionComment.author_name,
      { isAnonymous: Boolean(officialSolutionComment.is_anonymous) }
    );
  }, [officialSolutionComment, resolveAuthorProfile]);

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

  // @Mention filter untuk reply composer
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
    setEditLinks(parsedLinks);
    setEditLinkInput('');
    setEditingEditLinkIdx(null);
    setEditComposerTab('write');
    setShowEditUploadHelper(false);
    setIsEditingThread(true);
  };

  const handleCommitEditLink = () => {
    if (editLinkValidation.empty) return;
    if (!editLinkValidation.valid || !editLinkValidation.url) {
      notifyAlert?.(editLinkValidation.error || 'Tautan tidak valid.', 'error');
      return;
    }
    if (editingEditLinkIdx !== null) {
      setEditLinks((prev) =>
        prev.map((item, idx) => (idx === editingEditLinkIdx ? editLinkValidation.url : item))
      );
      setEditingEditLinkIdx(null);
      setEditLinkInput('');
      return;
    }
    if (editLinks.length >= MAX_ATTACHMENTS) {
      notifyAlert?.(`Maksimal ${MAX_ATTACHMENTS} lampiran.`, 'warning');
      return;
    }
    setEditLinks((prev) => [...prev, editLinkValidation.url]);
    setEditLinkInput('');
  };

  const handleStartEditAttachedLink = (idx) => {
    const target = editLinks[idx];
    if (!target) return;
    setEditingEditLinkIdx(idx);
    setEditLinkInput(target);
    window.setTimeout(() => editLinkInputRef.current?.focus(), 20);
  };

  const handleRemoveEditLink = (idx) => {
    setEditLinks((prev) => prev.filter((_, i) => i !== idx));
    if (editingEditLinkIdx === idx) {
      setEditingEditLinkIdx(null);
      setEditLinkInput('');
    } else if (editingEditLinkIdx !== null && idx < editingEditLinkIdx) {
      setEditingEditLinkIdx(editingEditLinkIdx - 1);
    }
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

    let candidateLinks = [...editLinks];
    if (editLinkInput.trim()) {
      if (!editLinkValidation.valid) {
        notifyAlert?.(editLinkValidation.error || 'Tautan lampiran tidak valid.', 'error');
        return;
      }
      if (editingEditLinkIdx !== null) {
        candidateLinks = candidateLinks.map((item, idx) =>
          idx === editingEditLinkIdx ? editLinkValidation.url : item
        );
      } else if (candidateLinks.length < MAX_ATTACHMENTS && editLinkValidation.url) {
        candidateLinks.push(editLinkValidation.url);
      }
    }

    setSavingThreadEdit(true);
    try {
      const ok = await onSaveEditThread(thread.id, {
        judul: editJudul,
        konten: editKonten,
        links: candidateLinks,
      });
      if (ok && isMountedRef.current) {
        setIsEditingThread(false);
        setEditLinkInput('');
        setEditingEditLinkIdx(null);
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

  // Handlers Balas & Kutip Komentar (tanpa membocorkan handle email komentar anonim)
  const handleReplyToComment = useCallback((comment, displayName) => {
    const isAnon = Boolean(comment.is_anonymous);
    const handle = deriveMentionHandle(displayName, comment.author_email, isAnon);
    const snippet =
      (comment.konten || '').length > 75
        ? `${comment.konten.slice(0, 75).trimEnd()}...`
        : comment.konten || '';

    setReplyTarget({
      id: comment.id,
      authorName: isAnon ? 'Mahasiswa Anonim' : displayName,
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
    const isAnon = Boolean(comment.is_anonymous);
    const quoted = formatBlockquoteSnippet(comment.konten || '');
    if (!quoted) return;
    const handle = deriveMentionHandle(displayName, comment.author_email, isAnon);
    const header = handle ? `@${handle}\n` : '';
    const block = `${header}${quoted}\n\n`;

    setReplyTarget({
      id: comment.id,
      authorName: isAnon ? 'Mahasiswa Anonim' : displayName,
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
      const ok = await onAddComment(thread, replyText, parentId, isAnonymousReply);
      if (ok && isMountedRef.current) {
        setReplyText('');
        setReplyTarget(null);
        setIsAnonymousReply(false);
        setMentionState(null);
        setReplyTab('write');
        writeSessionReplyDraft(thread.id, '');
      }
    } finally {
      sendingReplyRef.current = false;
      if (isMountedRef.current) setSendingReply(false);
    }
  };

  if (isGuest || !thread || typeof document === 'undefined') return null;

  const topAccentLine = officialSolutionComment
    ? 'from-[#059669] via-[#10B981] to-[#34D399]'
    : thread.is_locked
    ? 'from-[#D97706] via-[#F59E0B] to-[#FBBF24]'
    : isThreadMentionOnly
    ? 'from-[#4F46E5] via-[#6366F1] to-[#818CF8]'
    : 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]';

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
      className="fixed inset-0 z-[9995] bg-[#090E17]/70 backdrop-blur-xs flex items-center justify-center p-2 sm:p-5 animate-fade-in"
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
          className="btn-primary px-3 py-1.5 rounded-full text-xs font-extrabold shadow-xl"
        >
          <Quote className="w-3.5 h-3.5" />
          <span>Kutip</span>
        </button>
      )}

      <div
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass-strong w-full max-w-3xl max-h-[92vh] rounded-2xl sm:rounded-3xl flex flex-col overflow-hidden animate-card-enter"
      >
        {/* Garis Aksen Semantik */}
        <div
          aria-hidden="true"
          className={`h-[2.5px] w-full bg-gradient-to-r ${topAccentLine} shrink-0`}
        />

        {/* Top Navigation & Badges Bar */}
        <div className="px-4 sm:px-5 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <div className="inline-flex items-center rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)] p-0.5 shrink-0">
              <button
                type="button"
                onClick={onPrevThread}
                disabled={!hasPrevThread}
                aria-label="Diskusi sebelumnya"
                title="Sebelumnya (←)"
                className="w-7 h-7 rounded-full text-[var(--text-primary)] hover:bg-[var(--bg-muted)] hover:text-[var(--accent-royal)] disabled:opacity-35 disabled:pointer-events-none flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onNextThread}
                disabled={!hasNextThread}
                aria-label="Diskusi berikutnya"
                title="Berikutnya (→)"
                className="w-7 h-7 rounded-full text-[var(--text-primary)] hover:bg-[var(--bg-muted)] hover:text-[var(--accent-royal)] disabled:opacity-35 disabled:pointer-events-none flex items-center justify-center transition-colors duration-200 active:scale-95 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {isThreadMentionOnly && (
              <span
                title="Diskusi privat: hanya terlihat oleh pembuat, admin, dan mahasiswa yang di-mention"
                className="badge-indigo inline-flex items-center gap-1 text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full shrink-0"
              >
                <Lock className="w-2.5 h-2.5" />
                <span>Khusus Mention</span>
              </span>
            )}

            <span
              className={`text-[10.5px] font-bold px-2.5 py-0.5 rounded-full border shrink-0 ${getKategoriStyle(
                thread.kategori
              )}`}
            >
              {getKategoriShortLabel(thread.kategori)}
            </span>

            <span className="badge-indigo text-[10.5px] font-extrabold px-2 py-0.5 rounded-full shrink-0 tabular-nums">
              SMT {thread.semester || 3}
            </span>

            <span className="text-[10.5px] font-bold bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)] px-2 py-0.5 rounded-full truncate max-w-[140px] sm:max-w-[200px]">
              {thread.matkul || 'Umum'}
            </span>

            {thread.is_pinned && (
              <span className="badge-royal inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0">
                <Pin className="w-2.5 h-2.5" />
                <span className="hidden sm:inline">Semat</span>
              </span>
            )}

            {thread.is_locked && (
              <span className="badge-warning inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0">
                <Lock className="w-2.5 h-2.5" />
                <span className="hidden sm:inline">Dikunci</span>
              </span>
            )}

            {(officialSolutionComment || topAgreedCommentId) && (
              <span className="badge-success inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0">
                <CheckCircle2 className="w-2.5 h-2.5" />
                <span className="hidden sm:inline">Terjawab</span>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup detail diskusi"
            className="w-8 h-8 rounded-full bg-transparent hover:bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-200 active:scale-95 shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body (Hybrid Quora + Threads Layout) */}
        <div
          ref={scrollContainerRef}
          onScroll={() => {
            if (selectionQuote) setSelectionQuote(null);
          }}
          onMouseUp={evaluateTextSelection}
          onKeyUp={evaluateTextSelection}
          className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-4"
        >
          <div ref={quotableAreaRef} className="space-y-4">
            {/* Post Utama dengan Garis Konektor Vertikal */}
            <section className="flex items-stretch gap-3 sm:gap-3.5">
              <div className="flex flex-col items-center shrink-0">
                {isThreadAnonymous ? (
                  <span
                    title={authorInfo.displayName}
                    className="w-10 h-10 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center shrink-0"
                  >
                    <EyeOff className="w-5 h-5" />
                  </span>
                ) : (
                  <SafeAvatar
                    src={authorInfo.avatarUrl}
                    alt={authorInfo.displayName}
                    className="w-10 h-10 rounded-full object-cover border border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0"
                    fallback={
                      <span className="w-10 h-10 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#38BDF8]/40 text-xs font-extrabold inline-flex items-center justify-center shrink-0">
                        {getInitials(authorInfo.displayName)}
                      </span>
                    }
                  />
                )}
                {comments.length > 0 && (
                  <div
                    aria-hidden="true"
                    className="w-[2px] flex-1 min-h-[24px] mt-2 rounded-full bg-gradient-to-b from-[#3B82F6]/65 to-[var(--border-strong)]/60"
                  />
                )}
              </div>

              <div className="flex-1 min-w-0 space-y-3 pb-2">
                {/* Baris Author & Moderasi */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-extrabold text-[var(--text-primary)] truncate">
                        {authorInfo.displayName}
                      </span>
                      {isThreadAnonymous && isAdmin && authorInfo.realName && (
                        <span
                          title={`Identitas asli (Moderasi Admin): ${authorInfo.realName}`}
                          className="badge-danger inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0"
                        >
                          <ShieldCheck className="w-3 h-3" />
                          <span>Asli: {authorInfo.realName}</span>
                        </span>
                      )}
                      {!isThreadAnonymous && (
                        <ContributorBadge
                          points={authorInfo.points}
                          email={thread.author_email}
                          isAnonymous={isThreadAnonymous}
                          showPoints
                          compact
                        />
                      )}
                    </div>
                    <p
                      title={formatFullTimestamp(thread.created_at)}
                      className="text-[11px] text-[var(--text-muted)]"
                    >
                      {formatFullTimestamp(thread.created_at)} · {formatTimeAgo(thread.created_at)}
                    </p>
                  </div>

                  {(canEditThread || isAdmin || canDeleteThread) && (
                    <div className="flex flex-wrap items-center gap-1">
                      {canEditThread && !isEditingThread && (
                        <button
                          type="button"
                          onClick={handleStartEditThread}
                          className="badge-warning hover:opacity-90 active:scale-95 px-2.5 py-1 rounded-full text-[11px] font-bold inline-flex items-center gap-1 transition-all duration-200 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                      )}

                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            aria-pressed={Boolean(thread.is_pinned)}
                            onClick={() => onTogglePin(thread)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold inline-flex items-center gap-1 transition-all duration-200 active:scale-95 cursor-pointer ${
                              thread.is_pinned ? 'badge-royal' : 'btn-ghost'
                            }`}
                          >
                            <Pin className="w-3 h-3" />
                            <span>{thread.is_pinned ? 'Lepas' : 'Semat'}</span>
                          </button>

                          <button
                            type="button"
                            aria-pressed={Boolean(thread.is_locked)}
                            onClick={() => onToggleLock(thread)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold inline-flex items-center gap-1 transition-all duration-200 active:scale-95 cursor-pointer ${
                              thread.is_locked ? 'badge-warning' : 'btn-ghost'
                            }`}
                          >
                            {thread.is_locked ? (
                              <>
                                <Unlock className="w-3 h-3" />
                                <span>Buka</span>
                              </>
                            ) : (
                              <>
                                <Lock className="w-3 h-3" />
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
                          className="badge-danger hover:opacity-90 active:scale-95 px-2.5 py-1 rounded-full text-[11px] font-bold inline-flex items-center gap-1 transition-all duration-200 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Hapus</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Konten Thread atau Form Edit Thread */}
                {isEditingThread ? (
                  <form
                    onSubmit={handleSaveThreadChanges}
                    className="surface-subcard rounded-2xl p-3.5 sm:p-4 space-y-3"
                  >
                    <div className="relative">
                      <input
                        type="text"
                        maxLength={MAX_JUDUL_LENGTH}
                        value={editJudul}
                        aria-label="Judul diskusi"
                        onChange={(e) => setEditJudul(e.target.value)}
                        placeholder="Judul diskusi..."
                        className="w-full px-3.5 py-2 pr-16 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-semibold text-[var(--text-muted)] tabular-nums">
                        {editJudul.length}/{MAX_JUDUL_LENGTH}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleInsertEditSnippet('**', '**', 'teks')}
                          className="btn-ghost px-2 py-1 text-[11px]"
                        >
                          <Bold className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleInsertEditSnippet('`', '`', 'kode')}
                          className="btn-ghost px-2 py-1 text-[11px]"
                        >
                          <Code className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleInsertEditSnippet('\n> ', '', 'kutipan')}
                          className="btn-ghost px-2 py-1 text-[11px]"
                        >
                          <Quote className="w-3 h-3" />
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="segmented-control p-0.5 rounded-lg">
                          <button
                            type="button"
                            aria-pressed={editComposerTab === 'write'}
                            onClick={() => setEditComposerTab('write')}
                            className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold transition-colors duration-200 cursor-pointer ${
                              editComposerTab === 'write'
                                ? 'bg-[var(--accent-royal)] text-white'
                                : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            Tulis
                          </button>
                          <button
                            type="button"
                            aria-pressed={editComposerTab === 'preview'}
                            onClick={() => setEditComposerTab('preview')}
                            className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold inline-flex items-center gap-1 transition-colors duration-200 cursor-pointer ${
                              editComposerTab === 'preview'
                                ? 'bg-[var(--accent-royal)] text-white'
                                : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            <Eye className="w-2.5 h-2.5" />
                            <span>Pratinjau</span>
                          </button>
                        </div>
                        <span className="text-[10px] font-semibold text-[var(--text-muted)] tabular-nums">
                          {editKonten.length}/{MAX_KONTEN_LENGTH}
                        </span>
                      </div>
                    </div>

                    {editComposerTab === 'preview' ? (
                      <div className="w-full min-h-[100px] p-3 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-line">
                        {editKonten.trim() ? (
                          <InlineFormattedSnippet text={editKonten} />
                        ) : (
                          <span className="text-xs text-[var(--text-muted)]">Kosong.</span>
                        )}
                      </div>
                    ) : (
                      <textarea
                        ref={editKontenRef}
                        rows="4"
                        maxLength={MAX_KONTEN_LENGTH}
                        value={editKonten}
                        aria-label="Konten diskusi"
                        onChange={(e) => setEditKonten(e.target.value)}
                        className="w-full p-3 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] transition-colors duration-200"
                      />
                    )}

                    {/* Edit Lampiran Real-Time */}
                    <div className="p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                          <Paperclip className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                          <span>
                            Lampiran ({editLinks.length}/{MAX_ATTACHMENTS})
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowEditUploadHelper((prev) => !prev)}
                          className="btn-ghost text-[11px] px-2 py-0.5"
                        >
                          <UploadCloud className="w-3 h-3" />
                          <span>{showEditUploadHelper ? 'Tutup Host' : 'Host Upload'}</span>
                        </button>
                      </div>

                      {showEditUploadHelper && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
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

                      {(editLinks.length < MAX_ATTACHMENTS || editingEditLinkIdx !== null) && (
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5">
                            <div className="relative flex-1 min-w-0">
                              <Link2 className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                              <input
                                ref={editLinkInputRef}
                                type="url"
                                value={editLinkInput}
                                aria-label="Tambah atau ubah link lampiran"
                                onChange={(e) => setEditLinkInput(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handleCommitEditLink();
                                  } else if (e.key === 'Escape' && editingEditLinkIdx !== null) {
                                    e.preventDefault();
                                    setEditingEditLinkIdx(null);
                                    setEditLinkInput('');
                                  }
                                }}
                                placeholder="Tempel link HTTPS..."
                                className={`w-full pl-8 pr-20 py-1.5 bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] border rounded-xl text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors duration-200 ${
                                  !editLinkValidation.empty && !editLinkValidation.valid
                                    ? 'border-[#E11D48] dark:border-[#FB7185] focus:ring-rose-500/30'
                                    : 'border-[var(--border-strong)] focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)]'
                                }`}
                              />
                              {editLinkValidation.info && (
                                <span className="badge-indigo absolute right-2 top-1/2 -translate-y-1/2 text-[9.5px] font-extrabold px-1.5 py-0.5 rounded-full">
                                  {editLinkValidation.info.platformLabel}
                                </span>
                              )}
                            </div>

                            <button
                              type="button"
                              disabled={editLinkValidation.empty || !editLinkValidation.valid}
                              onClick={handleCommitEditLink}
                              className="btn-primary px-2.5 py-1.5 text-xs shrink-0 disabled:opacity-45"
                            >
                              {editingEditLinkIdx !== null ? (
                                <Check className="w-3.5 h-3.5" />
                              ) : (
                                <Plus className="w-3.5 h-3.5" />
                              )}
                            </button>

                            {editingEditLinkIdx !== null && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingEditLinkIdx(null);
                                  setEditLinkInput('');
                                }}
                                aria-label="Batal edit link"
                                className="btn-ghost w-7 h-7 p-0 shrink-0"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          {!editLinkValidation.empty && !editLinkValidation.valid && (
                            <p className="text-[11px] font-semibold text-[#E11D48] dark:text-[#FB7185] inline-flex items-center gap-1">
                              <AlertCircle className="w-3 h-3 shrink-0" />
                              <span>{editLinkValidation.error}</span>
                            </p>
                          )}
                        </div>
                      )}

                      {editLinks.length > 0 && (
                        <div className="space-y-1.5">
                          {editLinks.map((lnk, idx) => {
                            const info = parseMediaInfo(lnk);
                            return (
                              <div
                                key={`edit-lnk-${idx}-${lnk}`}
                                className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-xs ${
                                  editingEditLinkIdx === idx
                                    ? 'bg-[var(--accent-royal-soft)] border-[var(--accent-royal-border)]'
                                    : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)]'
                                }`}
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="badge-indigo text-[9.5px] font-extrabold px-1.5 py-0.5 rounded-full shrink-0">
                                    {info?.platformLabel || 'Tautan'}
                                  </span>
                                  <span className="text-[11px] text-[var(--text-secondary)] truncate">
                                    {lnk}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditAttachedLink(idx)}
                                    aria-label="Edit lampiran"
                                    className="p-1 rounded-full text-[var(--text-muted)] hover:text-[#D97706] dark:hover:text-[#FBBF24] hover:bg-amber-500/12 transition-colors duration-200 cursor-pointer"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveEditLink(idx)}
                                    aria-label="Hapus lampiran"
                                    className="p-1 rounded-full text-[var(--text-muted)] hover:text-[#E11D48] dark:hover:text-[#FB7185] hover:bg-rose-500/12 transition-colors duration-200 cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                          <MediaGallery
                            rawLinkLampiran={editLinks}
                            isPreview
                            onOpenLightbox={onOpenLightbox}
                          />
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setIsEditingThread(false)}
                        disabled={savingThreadEdit}
                        className="btn-ghost px-3 py-1.5 text-xs"
                      >
                        Batal
                      </button>
                      <button
                        type="submit"
                        disabled={savingThreadEdit}
                        className="btn-success px-4 py-1.5 text-xs"
                      >
                        {savingThreadEdit ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Check className="w-3.5 h-3.5" />
                        )}
                        <span>{savingThreadEdit ? 'Menyimpan...' : 'Simpan'}</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-2.5">
                    <h2 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] leading-snug">
                      {thread.judul}
                    </h2>

                    <div
                      data-quotable-author={isThreadAnonymous ? 'Mahasiswa Anonim' : authorInfo.displayName}
                      className="text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-line break-words select-text"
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

                {/* Bar Aksi Utama: Pill Upvote Reddit, Reaksi Emoji, Bookmark, Salin Link */}
                <div className="pt-2.5 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      aria-pressed={isUpvoted}
                      onClick={(e) => onToggleUpvote(e, thread)}
                      aria-label="Upvote diskusi"
                      className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-extrabold border transition-colors duration-200 active:scale-95 cursor-pointer ${
                        isUpvoted
                          ? 'bg-[var(--accent-royal)] text-white border-transparent shadow-2xs'
                          : 'bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-primary)] border-[var(--border-subtle)]'
                      }`}
                    >
                      <ArrowBigUp className={`w-4 h-4 ${isUpvoted ? 'fill-current' : ''}`} />
                      <span className="tabular-nums">{upvoteList.length}</span>
                    </button>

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
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-bold border transition-colors duration-200 active:scale-95 cursor-pointer ${
                              active
                                ? 'badge-royal'
                                : 'bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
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

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-pressed={Boolean(isBookmarked)}
                      onClick={(e) => onToggleBookmark(e, thread.id)}
                      className={`px-2.5 py-1 rounded-full text-xs font-bold inline-flex items-center gap-1 transition-colors duration-200 active:scale-95 cursor-pointer ${
                        isBookmarked ? 'badge-royal' : 'btn-ghost'
                      }`}
                    >
                      <Bookmark className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-current' : ''}`} />
                      <span className="hidden sm:inline">
                        {isBookmarked ? 'Tersimpan' : 'Simpan'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => onShareThreadInfo(e, thread)}
                      className="btn-ghost px-2.5 py-1 rounded-full text-xs active:scale-95"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Salin Link</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* Bagian Balasan + Blok Jawaban Terpilih (Gaya Quora + Threads) */}
            <section className="space-y-3 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-[var(--accent-cyan)]" />
                  <h3 className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] tabular-nums">
                    Balasan{comments.length > 0 ? ` (${comments.length})` : ''}
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {agreedOrSolvedCount > 0 && (
                    <button
                      type="button"
                      aria-pressed={onlyAgreedComments}
                      onClick={() => setOnlyAgreedComments((prev) => !prev)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors duration-200 cursor-pointer tabular-nums ${
                        onlyAgreedComments ? 'badge-success' : 'btn-ghost'
                      }`}
                    >
                      Disetujui ({agreedOrSolvedCount})
                    </button>
                  )}

                  <div className="inline-flex items-center gap-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-full px-2.5 py-1">
                    <ArrowDownUp className="w-3 h-3 text-[var(--text-muted)]" />
                    <select
                      value={commentSort}
                      onChange={(e) => setCommentSort(e.target.value)}
                      aria-label="Urutkan balasan"
                      className="text-[11px] font-bold text-[var(--text-primary)] bg-transparent focus:outline-none cursor-pointer"
                    >
                      <option value="terbaik">Terbaik</option>
                      <option value="terlama">Terlama</option>
                      <option value="terbaru">Terbaru</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Blok "Jawaban Terpilih" Disematkan di Paling Atas Daftar Komentar (Ala Quora) */}
              {officialSolutionComment && officialSolutionAuthor && (
                <div className="rounded-2xl p-3.5 sm:p-4 bg-emerald-500/[0.07] dark:bg-emerald-500/[0.12] border border-emerald-500/45 ring-1 ring-emerald-500/20 space-y-2.5 animate-fade-in">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-emerald-500/20">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-6 h-6 rounded-lg bg-[#059669] text-white inline-flex items-center justify-center shrink-0">
                        <ShieldCheck className="w-3.5 h-3.5" />
                      </span>
                      <span className="text-xs font-extrabold text-[#059669] dark:text-[#34D399]">
                        Jawaban Terpilih
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        const el = document.getElementById(
                          `comment-node-${officialSolutionComment.id}`
                        );
                        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      }}
                      className="text-[11px] font-bold text-[#059669] dark:text-[#34D399] hover:underline cursor-pointer"
                    >
                      Lihat di alur
                    </button>
                  </div>

                  <div className="flex items-start gap-2.5">
                    {officialSolutionComment.is_anonymous ? (
                      <span
                        title={officialSolutionAuthor.displayName}
                        className="w-7 h-7 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-emerald-500/35 inline-flex items-center justify-center shrink-0 mt-0.5"
                      >
                        <EyeOff className="w-3.5 h-3.5" />
                      </span>
                    ) : (
                      <SafeAvatar
                        src={officialSolutionAuthor.avatarUrl}
                        alt={officialSolutionAuthor.displayName}
                        className="w-7 h-7 rounded-full object-cover border border-emerald-500/35 bg-[var(--bg-surface)] shrink-0 mt-0.5"
                        fallback={
                          <span className="w-7 h-7 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#38BDF8]/35 text-[10px] font-extrabold inline-flex items-center justify-center shrink-0 mt-0.5">
                            {getInitials(officialSolutionAuthor.displayName)}
                          </span>
                        }
                      />
                    )}
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                          {officialSolutionAuthor.displayName}
                        </span>
                        {officialSolutionComment.is_anonymous &&
                          isAdmin &&
                          officialSolutionAuthor.realName && (
                            <span
                              title={`Identitas asli (Moderasi Admin): ${officialSolutionAuthor.realName}`}
                              className="badge-danger inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0"
                            >
                              <ShieldCheck className="w-2.5 h-2.5" />
                              <span>{officialSolutionAuthor.realName}</span>
                            </span>
                          )}
                        {!officialSolutionComment.is_anonymous && (
                          <ContributorBadge
                            points={officialSolutionAuthor.points}
                            email={officialSolutionComment.author_email}
                            isAnonymous={Boolean(officialSolutionComment.is_anonymous)}
                            compact
                          />
                        )}
                        <span className="text-[11px] text-[var(--text-muted)]">
                          · {formatTimeAgo(officialSolutionComment.created_at)}
                        </span>
                      </div>
                      <div
                        data-quotable-author={
                          officialSolutionComment.is_anonymous
                            ? 'Mahasiswa Anonim'
                            : officialSolutionAuthor.displayName
                        }
                        className="text-[13px] sm:text-[13.5px] text-[var(--text-primary)] leading-relaxed whitespace-pre-line break-words select-text"
                      >
                        <FormattedText text={officialSolutionComment.konten} maxChars={900} />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Daftar Pohon Komentar Berjenjang */}
              {commentTree.length === 0 ? (
                <div className="surface-subcard rounded-2xl border-dashed border-[var(--border-strong)] p-6 text-center">
                  <p className="text-xs font-semibold text-[var(--text-muted)]">
                    {onlyAgreedComments ? 'Belum ada jawaban yang disetujui.' : 'Belum ada balasan.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {commentTree.map((rootNode, idx) => (
                    <CommentNode
                      key={rootNode.id}
                      node={rootNode}
                      depth={0}
                      isLastSibling={idx === commentTree.length - 1}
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
        <div className="px-4 sm:px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)] shrink-0 space-y-2">
          {typingNamesList.length > 0 && (
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--accent-cyan)] animate-fade-in">
              <Sparkles className="w-3.5 h-3.5 animate-pulse" />
              <span>
                {typingNamesList.length === 1
                  ? `${typingNamesList[0]} sedang mengetik...`
                  : `${typingNamesList.slice(0, 2).join(', ')} sedang mengetik...`}
              </span>
            </div>
          )}

          {thread.is_locked && !isAdmin ? (
            <div className="badge-warning flex items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-bold">
              <Lock className="w-4 h-4 shrink-0" />
              <span>Diskusi dikunci moderator.</span>
            </div>
          ) : (
            <form onSubmit={handleSubmitReply} className="space-y-2">
              {replyTarget && (
                <div className="badge-royal flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CornerDownRight className="w-3.5 h-3.5 shrink-0" />
                    <span className="font-extrabold shrink-0">
                      Balas {replyTarget.authorName}:
                    </span>
                    <span className="opacity-85 truncate">"{replyTarget.snippet}"</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyTarget(null)}
                    aria-label="Batalkan target balasan"
                    className="w-5 h-5 rounded-full hover:bg-black/10 flex items-center justify-center cursor-pointer shrink-0 transition-colors duration-200"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Toolbar Formatting, Toggle Balas Anonim & Switch Tulis/Pratinjau */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleInsertReplySnippet('**', '**', 'teks')}
                    className="btn-ghost px-2 py-1 text-[11px]"
                  >
                    <Bold className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertReplySnippet('`', '`', 'kode')}
                    className="btn-ghost px-2 py-1 text-[11px]"
                  >
                    <Code className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertReplySnippet('\n> ', '', 'kutipan')}
                    className="btn-ghost px-2 py-1 text-[11px]"
                  >
                    <Quote className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertReplySnippet('@', '', '')}
                    className="btn-ghost px-2 py-1 text-[11px]"
                  >
                    @Mention
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={isAnonymousReply}
                    onClick={() => setIsAnonymousReply((prev) => !prev)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold border inline-flex items-center gap-1 transition-all duration-200 active:scale-95 cursor-pointer ${
                      isAnonymousReply
                        ? 'bg-[#0F172A] text-[#38BDF8] border-[#38BDF8]/65 dark:bg-sky-500/20 dark:text-[#38BDF8]'
                        : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <EyeOff className="w-3 h-3" />
                    <span>Balas Anonim</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <div className="segmented-control p-0.5 rounded-lg">
                    <button
                      type="button"
                      aria-pressed={replyTab === 'write'}
                      onClick={() => setReplyTab('write')}
                      className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold transition-colors duration-200 cursor-pointer ${
                        replyTab === 'write'
                          ? 'bg-[var(--accent-royal)] text-white'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      Tulis
                    </button>
                    <button
                      type="button"
                      aria-pressed={replyTab === 'preview'}
                      onClick={() => setReplyTab('preview')}
                      className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold inline-flex items-center gap-1 transition-colors duration-200 cursor-pointer ${
                        replyTab === 'preview'
                          ? 'bg-[var(--accent-royal)] text-white'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      <Eye className="w-2.5 h-2.5" />
                      <span>Pratinjau</span>
                    </button>
                  </div>

                  <span className="text-[10px] font-semibold text-[var(--text-muted)] tabular-nums">
                    {replyText.length}/{MAX_COMMENT_LENGTH}
                  </span>
                </div>
              </div>

              {/* Popup Autocomplete @Mention */}
              {mentionState && filteredMentions.length > 0 && replyTab === 'write' && (
                <div className="liquid-glass-strong rounded-xl overflow-hidden animate-fade-in">
                  <div className="px-3 py-1 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] flex items-center justify-between text-[10px] font-bold text-[var(--text-muted)]">
                    <span>Mention</span>
                    <span>↑↓ • Enter</span>
                  </div>
                  <div className="max-h-36 overflow-y-auto divide-y divide-[var(--border-subtle)]">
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
                          className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 transition-colors duration-200 cursor-pointer ${
                            active
                              ? 'bg-[var(--accent-royal-soft)]'
                              : 'hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <SafeAvatar
                              src={cand.avatarUrl}
                              alt={cand.label}
                              className="w-5 h-5 rounded-full object-cover border border-[var(--border-subtle)] shrink-0 bg-[var(--bg-surface)]"
                              fallback={
                                <span className="w-5 h-5 rounded-full bg-[#0F172A] text-[#38BDF8] text-[9px] font-extrabold inline-flex items-center justify-center shrink-0">
                                  {getInitials(cand.label)}
                                </span>
                              }
                            />
                            <span className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                              {cand.label}
                            </span>
                          </div>
                          <span className="badge-royal text-[11px] font-bold px-2 py-0.5 rounded-full shrink-0">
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
                  <div className="flex-1 min-h-[52px] max-h-32 overflow-y-auto p-3 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-2xl text-xs sm:text-sm text-[var(--text-secondary)] whitespace-pre-line">
                    {replyText.trim() ? (
                      <InlineFormattedSnippet text={replyText} />
                    ) : (
                      <span className="text-xs text-[var(--text-muted)]">Kosong.</span>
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
                      isAnonymousReply
                        ? 'Tulis balasan sebagai Mahasiswa Anonim...'
                        : replyTarget
                        ? `Balas ${replyTarget.authorName}...`
                        : 'Tulis balasan... (@mention, Ctrl+Enter kirim)'
                    }
                    className="flex-1 p-3 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-2xl text-xs sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal)]/30 focus:border-[var(--accent-royal)] resize-none transition-colors duration-200"
                  />
                )}

                <button
                  type="submit"
                  disabled={sendingReply || !replyText.trim()}
                  className="btn-primary px-4 py-3 rounded-2xl text-xs font-extrabold shrink-0 active:scale-95"
                >
                  {sendingReply ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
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