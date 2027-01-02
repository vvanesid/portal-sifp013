import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import SafeAvatar from './SafeAvatar';
import ContributorBadge from './ContributorBadge';
import {
  UPVOTE_BUTTON_CLASSES,
  buildSafeRoutePath,
  normalizeEmail,
  readStorageJson,
  readStorageJsonWithTTL,
  removeStorageKey,
  sanitizePlainText,
  triggerHaptic,
  writeStorageJson,
  writeStorageJsonWithTTL,
} from '../utils/portalUtils';
import { triggerMicroCelebration } from '../utils/contributorUtils';
import {
  buildMentionHandle,
  filterMentionCandidates,
  getActiveMentionQuery,
  insertMentionAtCursor,
} from '../utils/mentionHelper';
import {
  FormattedText,
  InlineFormattedSnippet,
  MAX_ATTACHMENTS,
  MediaGallery,
  UPLOAD_PLATFORMS,
  formatFullTimestamp,
  formatTimeAgo,
  getInitials,
  getThreadBadgeSpec,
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
  Bell,
  BellRing,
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
  MoreVertical,
  Paperclip,
  Pin,
  Plus,
  Quote,
  Reply,
  Send,
  Share2,
  ShieldCheck,
  SmilePlus,
  Sparkles,
  ThumbsUp,
  Trash2,
  Unlock,
  UploadCloud,
  WifiOff,
  X,
} from 'lucide-react';

const MAX_JUDUL_LENGTH = 140;
const MAX_KONTEN_LENGTH = 5000;
const MAX_COMMENT_LENGTH = 3000;
const MAX_VISUAL_NEST_DEPTH = 3;
const TYPING_THROTTLE_MS = 1800;
const TYPING_EXPIRE_MS = 3500;
const REPLY_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const EDITED_COMMENTS_STORAGE_KEY = 'sifp013_forum_edited_comments_v1';
const STRICT_MODE_JOIN_DELAY_MS = 60;
const MODAL_FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

const REACTION_ITEMS = [
  { key: 'like', emoji: '👍', label: 'Suka', tintCls: 'badge-royal' },
  { key: 'fire', emoji: '🔥', label: 'Mantap', tintCls: 'badge-warning' },
  { key: 'idea', emoji: '💡', label: 'Ide', tintCls: 'badge-info' },
  { key: 'laugh', emoji: '😂', label: 'Lucu', tintCls: 'badge-warning' },
  { key: 'clap', emoji: '👏', label: 'Apresiasi', tintCls: 'badge-success' },
  { key: 'heart', emoji: '❤️', label: 'Terima Kasih', tintCls: 'badge-danger' },
];

function sanitizeModalInput(rawVal, maxLen, preserveNewlines = true) {
  return sanitizePlainText(rawVal, { maxLen, preserveNewlines });
}

function isRecordEdited(createdAt, updatedAt) {
  if (!createdAt || !updatedAt) return false;
  const cTs = new Date(createdAt).getTime();
  const uTs = new Date(updatedAt).getTime();
  return Number.isFinite(cTs) && Number.isFinite(uTs) && uTs - cTs > 60000;
}

function readEditedCommentIds() {
  const raw = readStorageJson(EDITED_COMMENTS_STORAGE_KEY, []);
  return Array.isArray(raw) ? Array.from(new Set(raw.map(String))).slice(0, 200) : [];
}

// Draf balasan terisolasi per akun + thread (prefix sifp013_forum_draft_ di-flush otomatis saat logout)
function getReplyDraftKey(userEmail, threadId) {
  const scope = normalizeEmail(userEmail) || 'guest';
  return `sifp013_forum_draft_reply_${scope}_${String(threadId)}`;
}

function readScopedReplyDraft(userEmail, threadId) {
  if (!userEmail || threadId === null || threadId === undefined) return '';
  const val = readStorageJsonWithTTL(getReplyDraftKey(userEmail, threadId), REPLY_DRAFT_TTL_MS, '');
  return typeof val === 'string' ? val.slice(0, MAX_COMMENT_LENGTH) : '';
}

function writeScopedReplyDraft(userEmail, threadId, value) {
  if (!userEmail || threadId === null || threadId === undefined) return;
  const key = getReplyDraftKey(userEmail, threadId);
  if (value && value.trim()) {
    writeStorageJsonWithTTL(key, value.slice(0, MAX_COMMENT_LENGTH));
  } else {
    removeStorageKey(key);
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

function deriveMentionHandle(displayName, email, isAnonymous = false, mentionDirectory = null) {
  if (isAnonymous || isAnonymousDisplayLabel(displayName)) return '';

  if (mentionDirectory && typeof mentionDirectory.resolveToken === 'function') {
    const byName = mentionDirectory.resolveToken(displayName);
    if (byName?.handle) return byName.handle;
    const bySlug = mentionDirectory.resolveToken(buildMentionHandle(displayName));
    if (bySlug?.handle) return bySlug.handle;
    if (email) {
      const byEmailLocal = mentionDirectory.resolveToken(String(email).split('@')[0]);
      if (byEmailLocal?.handle) return byEmailLocal.handle;
    }
  }

  const fallbackHandle = buildMentionHandle(displayName || email?.split('@')[0] || '');
  return fallbackHandle.length >= 2 ? fallbackHandle : '';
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
  isOnline,
  normalizedUserEmail,
  isAdmin,
  solutionCommentId,
  topAgreedCommentId,
  localAgrees,
  votingThreadId,
  editingCommentId,
  editingCommentText,
  savingCommentEdit,
  editedCommentIdSet,
  mentionDirectory,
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
  onOpenProfile,
}) {
  const [collapsed, setCollapsed] = useState(false);

  const isCommentAnonymous = Boolean(node.is_anonymous);
  const commentAuthorEmail = normalizeEmail(node.author_email);
  const threadAuthorEmail = normalizeEmail(thread.author_email);
  const isThreadOwner = Boolean(threadAuthorEmail) && threadAuthorEmail === normalizedUserEmail;
  const isCommentOwner = Boolean(commentAuthorEmail) && commentAuthorEmail === normalizedUserEmail;
  const isThreadCreator = Boolean(commentAuthorEmail) && commentAuthorEmail === threadAuthorEmail;
  const showOpBadge = isThreadCreator && (!isCommentAnonymous || Boolean(thread.is_anonymous));
  const isEdited =
    Boolean(editedCommentIdSet?.has(String(node.id))) ||
    isRecordEdited(node.created_at, node.updated_at);

  const authorInfo = resolveAuthorProfile(node.author_email, node.author_name, {
    isAnonymous: isCommentAnonymous,
  });
  const canOpenAuthorProfile = Boolean(
    typeof onOpenProfile === 'function' && (!isCommentAnonymous || isAdmin)
  );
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

  const hasChildren = node.children.length > 0;
  const hasVisibleChildren = hasChildren && !collapsed;
  const showVerticalConnector = hasVisibleChildren || (depth > 0 && !isLastSibling);
  const avatarSizeCls = depth === 0 ? 'w-8 h-8 text-[11px]' : 'w-7 h-7 text-[10px]';
  const connectorColorCls = isOfficialSolution
    ? 'bg-[var(--status-success-border)]'
    : 'bg-[var(--border-strong)]';

  const nextDepth = Math.min(depth + 1, MAX_VISUAL_NEST_DEPTH);

  const handleOpenCommentAuthor = (e) => {
    if (!canOpenAuthorProfile) return;
    e.stopPropagation();
    onOpenProfile({
      email: isCommentAnonymous && !isAdmin ? '' : commentAuthorEmail,
      nama: authorInfo.realName || authorInfo.displayName,
      displayName: authorInfo.displayName,
      avatar_url: isCommentAnonymous && !isAdmin ? '' : authorInfo.avatarUrl || '',
      isAnonymous: isCommentAnonymous,
    });
  };

  return (
    <div id={`comment-node-${node.id}`} className="relative">
      <div className="flex items-stretch gap-2.5 sm:gap-3">
        {/* Kolom Kiri: Avatar + Garis Vertikal Cabang Interaktif */}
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
              className={`${avatarSizeCls} rounded-full object-cover border border-[var(--border-solid)] bg-[var(--surface-1)] shrink-0 mt-0.5`}
              fallback={
                <span
                  className={`${avatarSizeCls} rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] font-extrabold inline-flex items-center justify-center shrink-0 mt-0.5`}
                >
                  {getInitials(authorInfo.displayName)}
                </span>
              }
            />
          )}

          {showVerticalConnector &&
            (hasChildren ? (
              <button
                type="button"
                aria-expanded={!collapsed}
                aria-label={
                  collapsed
                    ? `Tampilkan ${node.children.length} balasan cabang`
                    : `Sembunyikan ${node.children.length} balasan cabang`
                }
                title={collapsed ? 'Buka cabang balasan' : 'Tutup cabang balasan'}
                onClick={() => setCollapsed((prev) => !prev)}
                className="group/branch flex-1 w-5 mt-1.5 flex justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] rounded-full"
              >
                <span
                  className={`w-[2px] group-hover/branch:w-[3px] flex-1 min-h-[18px] rounded-full transition-colors duration-150 ${connectorColorCls} group-hover/branch:bg-[#38BDF8]`}
                />
              </button>
            ) : (
              <div
                aria-hidden="true"
                className={`w-[2px] flex-1 min-h-[18px] mt-1.5 rounded-full ${connectorColorCls}`}
              />
            ))}
        </div>

        {/* Kolom Kanan: Kartu Komentar & Balasan */}
        <div className={`flex-1 min-w-0 ${hasVisibleChildren ? 'pb-2.5' : 'pb-1'}`}>
          <div
            className={`rounded-2xl p-3 sm:p-3.5 border transition-colors duration-150 ${
              isOfficialSolution
                ? 'bg-[var(--status-success-bg)] border-[var(--status-success-border)] glow-accent-left glow-stripe-emerald pl-4'
                : isTopAgreed
                ? 'bg-[var(--accent-royal-soft)] border-[var(--accent-royal-border)]'
                : 'surface-sub hover:border-[var(--border-strong)]'
            }`}
          >
            {/* Header Komentar */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1.5">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                {canOpenAuthorProfile ? (
                  <button
                    type="button"
                    onClick={handleOpenCommentAuthor}
                    aria-label={`Lihat profil ${authorInfo.displayName}`}
                    className="text-xs font-extrabold text-[var(--text-primary)] hover:text-[var(--accent-royal)] hover:underline truncate max-w-[155px] sm:max-w-[220px] transition-colors duration-150 cursor-pointer text-left"
                  >
                    {authorInfo.displayName}
                  </button>
                ) : (
                  <span className="text-xs font-extrabold text-[var(--text-primary)] truncate max-w-[155px] sm:max-w-[220px]">
                    {authorInfo.displayName}
                  </span>
                )}

                {isCommentAnonymous && isAdmin && authorInfo.realName && (
                  <button
                    type="button"
                    onClick={handleOpenCommentAuthor}
                    title={`Identitas asli (Moderasi Admin): ${authorInfo.realName}`}
                    className="badge-danger inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0 cursor-pointer"
                  >
                    <ShieldCheck className="w-2.5 h-2.5" />
                    <span className="truncate max-w-[100px]">{authorInfo.realName}</span>
                  </button>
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
                    <span>Solusi</span>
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
                {isEdited && <span className="ml-1 italic">(diedit)</span>}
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
                  className="w-full p-2.5 bg-[var(--surface-1)] border border-[var(--accent-royal)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] transition-colors duration-150"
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
                      className="btn-ghost min-h-[38px] px-3 py-1.5 text-xs"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      onClick={() => onConfirmEditComment(node)}
                      disabled={savingCommentEdit || !isOnline}
                      className="btn-success min-h-[38px] px-3.5 py-1.5 text-xs"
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
              <div className="text-[13px] sm:text-[13.5px] text-[var(--text-primary)] leading-relaxed whitespace-pre-line break-words select-text">
                <FormattedText
                  text={node.konten}
                  maxChars={1600}
                  mentionDirectory={mentionDirectory}
                  onMentionClick={onOpenProfile}
                />
              </div>
            )}

            {/* Bar Aksi Komentar */}
            {!isEditingThis && (
              <div className="mt-2 pt-2 border-t border-[var(--border-widget)] flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={hasAgreed}
                    disabled={isTemp || !isOnline || votingThreadId === thread.id}
                    onClick={(e) => {
                      triggerHaptic(10);
                      onToggleAgree(e, node, thread);
                    }}
                    aria-label={
                      hasAgreed
                        ? `Batalkan persetujuan (${agreeEmails.length} setuju)`
                        : `Setujui jawaban (${agreeEmails.length} setuju)`
                    }
                    className={`min-h-[40px] sm:min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold border transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-50 ${
                      hasAgreed
                        ? `${UPVOTE_BUTTON_CLASSES.active} liquid-pop-active`
                        : 'bg-[var(--surface-1)] text-[var(--text-secondary)] border-[var(--border-widget)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
                    }`}
                  >
                    <ThumbsUp
                      className={`w-3 h-3 ${hasAgreed ? 'fill-current animate-upvote-pop' : ''}`}
                    />
                    <span>Setuju</span>
                    {agreeEmails.length > 0 && (
                      <span
                        key={agreeEmails.length}
                        className="tabular-nums animate-odometer-up"
                      >
                        {agreeEmails.length}
                      </span>
                    )}
                  </button>

                  {canReply && (
                    <button
                      type="button"
                      onClick={() => onReplyToComment(node, authorInfo.displayName)}
                      className="min-h-[40px] sm:min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] transition-colors duration-150 active:scale-95 cursor-pointer"
                    >
                      <Reply className="w-3 h-3" />
                      <span>Balas</span>
                    </button>
                  )}

                  {canReply && (
                    <button
                      type="button"
                      onClick={() => onQuoteComment(node, authorInfo.displayName)}
                      className="min-h-[40px] sm:min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold text-[var(--text-muted)] hover:text-[var(--accent-royal)] hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 active:scale-95 cursor-pointer"
                    >
                      <Quote className="w-3 h-3" />
                      <span>Kutip</span>
                    </button>
                  )}

                  {canMarkSolution && (
                    <button
                      type="button"
                      aria-pressed={isOfficialSolution}
                      disabled={!isOnline}
                      onClick={(e) => {
                        triggerHaptic(10);
                        if (!isOfficialSolution) {
                          triggerMicroCelebration(e.currentTarget);
                        }
                        onToggleSolution(thread.id, node.id);
                      }}
                      className={`min-h-[40px] sm:min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-50 ${
                        isOfficialSolution
                          ? 'btn-success'
                          : 'text-[var(--text-muted)] hover:text-[var(--status-success-text)] hover:bg-[var(--status-success-bg)]'
                      }`}
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      <span>{isOfficialSolution ? 'Lepas' : 'Solusi'}</span>
                    </button>
                  )}
                </div>

                {canEditOrDelete && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onStartEditComment(node)}
                      title="Edit balasan"
                      aria-label="Edit balasan"
                      className="w-10 h-10 sm:w-9 sm:h-9 rounded-full bg-[var(--surface-1)] hover:bg-[var(--status-warning-bg)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--status-warning-text)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={() => onRequestDeleteComment(node)}
                      title="Hapus balasan"
                      aria-label="Hapus balasan"
                      className="w-10 h-10 sm:w-9 sm:h-9 rounded-full bg-[var(--surface-1)] hover:bg-[var(--status-danger-bg)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--status-danger-text)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Toggle & Sub-tree Balasan */}
          {hasChildren && (
            <div className="mt-2 space-y-2">
              <button
                type="button"
                aria-expanded={!collapsed}
                onClick={() => setCollapsed((prev) => !prev)}
                className="min-h-[34px] inline-flex items-center gap-1 text-[11px] font-bold text-[var(--accent-royal)] hover:underline px-2 py-0.5 rounded-lg hover:bg-[var(--accent-royal-soft)] transition-colors duration-150 cursor-pointer tabular-nums"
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
                      isOnline={isOnline}
                      normalizedUserEmail={normalizedUserEmail}
                      isAdmin={isAdmin}
                      solutionCommentId={solutionCommentId}
                      topAgreedCommentId={topAgreedCommentId}
                      localAgrees={localAgrees}
                      votingThreadId={votingThreadId}
                      editingCommentId={editingCommentId}
                      editingCommentText={editingCommentText}
                      savingCommentEdit={savingCommentEdit}
                      editedCommentIdSet={editedCommentIdSet}
                      mentionDirectory={mentionDirectory}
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
                      onOpenProfile={onOpenProfile}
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
  isFollowed = false,
  isThreadEditedProp = false,
  solutionCommentId,
  reactionsMap,
  localAgrees,
  votingThreadId,
  mentionCandidates = [],
  mentionDirectory = null,
  relatedThreads = [],
  resolveAuthorProfile,
  hasPrevThread,
  hasNextThread,
  prevThreadTitle = '',
  nextThreadTitle = '',
  onPrevThread,
  onNextThread,
  onSelectRelatedThread,
  onClose,
  onToggleUpvote,
  onToggleBookmark,
  onToggleFollow,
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
  onOpenProfile,
  requireLogin,
  notifyAlert,
}) {
  const threadId = thread?.id ?? null;
  const isThreadAnonymous = Boolean(thread?.is_anonymous);
  const isThreadMentionOnly = Boolean(thread?.is_mention_only);
  const threadAuthorEmail = normalizeEmail(thread?.author_email);
  const isThreadOwner =
    !isGuest && Boolean(threadAuthorEmail) && threadAuthorEmail === normalizedUserEmail;
  const canEditThread = !isGuest && (isAdmin || isThreadOwner);
  const canDeleteThread = !isGuest && (isAdmin || isThreadOwner);
  const hasThreadMenuActions = Boolean(canEditThread || isAdmin || canDeleteThread);
  const isThreadEdited =
    Boolean(isThreadEditedProp) || isRecordEdited(thread?.created_at, thread?.updated_at);

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [reactionAnchorRect, setReactionAnchorRect] = useState(null);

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
  const [editedCommentIds, setEditedCommentIds] = useState(() => readEditedCommentIds());

  // State Form Balasan Baru (terisolasi per user + thread)
  const [replyText, setReplyText] = useState(() =>
    readScopedReplyDraft(normalizedUserEmail, threadId)
  );
  const [replyTab, setReplyTab] = useState('write');
  const [replyTarget, setReplyTarget] = useState(null);
  const [isAnonymousReply, setIsAnonymousReply] = useState(false);
  const [sendingReply, setSendingReply] = useState(false);

  // State @Mention Autocomplete Balasan
  const [mentionState, setMentionState] = useState(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);

  // State Realtime Typing Indicator
  const [typingUsers, setTypingUsers] = useState({});

  const modalBackdropRef = useRef(null);
  const modalDialogRef = useRef(null);
  const previousFocusRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const readingProgressRef = useRef(null);
  const threadMenuRef = useRef(null);
  const reactionPickerRef = useRef(null);
  const reactionPopoverRef = useRef(null);
  const replyTextareaRef = useRef(null);
  const editKontenRef = useRef(null);
  const editLinkInputRef = useRef(null);
  const typingChannelRef = useRef(null);
  const lastTypingSentAtRef = useRef(0);
  const sendingReplyRef = useRef(false);
  const mouseDownOnBackdropRef = useRef(false);
  const historyPushedRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const isMountedRef = useRef(true);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Pantau status koneksi agar mutasi nonaktif saat offline tanpa menghapus draf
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

  // Sinkronisasi 1 entri history ringan (URL bersih History API /forum?thread={id}) agar Back Android menutup modal
  useEffect(() => {
    if (isGuest || !threadId || typeof window === 'undefined') return undefined;

    const targetPath = buildSafeRoutePath('forum', { threadId: String(threadId) });
    if (!historyPushedRef.current) {
      historyPushedRef.current = true;
      window.history.pushState(
        { route: 'forum', overlay: 'thread-detail', threadId: String(threadId) },
        '',
        targetPath
      );
    }

    const handlePopState = () => {
      if (
        document.querySelector(
          '[data-confirm-modal="true"], [data-forum-lightbox="true"], [data-avatar-lightbox="true"]'
        )
      ) {
        return;
      }
      historyPushedRef.current = false;
      onCloseRef.current?.();
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (historyPushedRef.current) {
        historyPushedRef.current = false;
        if (window.history.state?.overlay === 'thread-detail') {
          window.history.replaceState({ route: 'forum' }, '', '/forum');
        }
      }
    };
  }, [isGuest, threadId]);

  // Tutup menu konteks ⋮ saat klik di luar
  useEffect(() => {
    if (!threadMenuOpen) return undefined;
    const handleOutside = (e) => {
      if (threadMenuRef.current && !threadMenuRef.current.contains(e.target)) {
        setThreadMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [threadMenuOpen]);

  // Tutup popover reaction picker (+) portal saat klik di luar, scroll, atau resize
  useEffect(() => {
    if (!reactionPickerOpen) return undefined;
    const scrollEl = scrollContainerRef.current;

    const handleOutside = (e) => {
      if (
        reactionPickerRef.current?.contains(e.target) ||
        reactionPopoverRef.current?.contains(e.target)
      ) {
        return;
      }
      setReactionPickerOpen(false);
      setReactionAnchorRect(null);
    };

    const handleDismissOnMove = () => {
      setReactionPickerOpen(false);
      setReactionAnchorRect(null);
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('resize', handleDismissOnMove, { passive: true });
    scrollEl?.addEventListener('scroll', handleDismissOnMove, { passive: true });

    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('resize', handleDismissOnMove);
      scrollEl?.removeEventListener('scroll', handleDismissOnMove);
    };
  }, [reactionPickerOpen]);

  // Kunci scroll halaman latar tanpa double-shift + fokus awal ke dialog modal
  useEffect(() => {
    if (isGuest || typeof document === 'undefined') return undefined;
    const currentBackdrop = modalBackdropRef.current;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    const prevPaddingRight = document.body.style.paddingRight;
    const supportsStableGutter =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('scrollbar-gutter', 'stable');
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

    document.body.style.overflow = 'hidden';
    if (!supportsStableGutter && scrollbarWidth > 0 && !prevPaddingRight) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }

    const focusTimer = window.setTimeout(() => {
      modalDialogRef.current?.focus({ preventScroll: true });
    }, 30);

    return () => {
      window.clearTimeout(focusTimer);
      const otherModals = Array.from(
        document.querySelectorAll('[data-confirm-modal="true"], [data-portal-modal="true"]')
      ).filter((el) => el !== currentBackdrop);
      if (otherModals.length === 0) {
        document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
        document.body.style.paddingRight = prevPaddingRight;
      }
      if (
        previousFocusRef.current &&
        document.contains(previousFocusRef.current) &&
        typeof previousFocusRef.current.focus === 'function'
      ) {
        previousFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, [isGuest]);

  // Reset state lokal saat berpindah thread lewat Prev / Next
  useEffect(() => {
    setThreadMenuOpen(false);
    setReactionPickerOpen(false);
    setReactionAnchorRect(null);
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
    setReplyTab('write');
    setTypingUsers({});
    setReplyText(readScopedReplyDraft(normalizedUserEmail, threadId));
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    if (readingProgressRef.current) {
      readingProgressRef.current.style.transform = 'scaleX(0)';
    }
  }, [normalizedUserEmail, threadId]);

  useEffect(() => {
    if (isGuest) return;
    writeScopedReplyDraft(normalizedUserEmail, threadId, replyText);
  }, [isGuest, normalizedUserEmail, threadId, replyText]);

  const handleGoPrevThread = useCallback(() => {
    if (!hasPrevThread) return;
    onPrevThread?.();
  }, [hasPrevThread, onPrevThread]);

  const handleGoNextThread = useCallback(() => {
    if (!hasNextThread) return;
    onNextThread?.();
  }, [hasNextThread, onNextThread]);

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
    if (
      isGuest ||
      !isOnline ||
      !normalizedUserEmail ||
      !typingChannelRef.current ||
      !isSupabaseConfigured
    ) {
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
  }, [isGuest, isOnline, normalizedUserEmail, isAnonymousReply, currentUserName, userEmail]);

  // Listener keyboard diam-diam + Focus Trap WCAG AA+ dengan stacking guard
  useEffect(() => {
    if (isGuest) return undefined;
    const handleKeyDown = (e) => {
      if (
        document.querySelector(
          '[data-confirm-modal="true"], [data-forum-lightbox="true"], [data-avatar-lightbox="true"]'
        )
      ) {
        return;
      }

      const portalModals = document.querySelectorAll('[data-portal-modal="true"]');
      const topModal = portalModals[portalModals.length - 1];
      if (modalBackdropRef.current && topModal && topModal !== modalBackdropRef.current) {
        return;
      }

      if (e.key === 'Tab' && modalDialogRef.current) {
        const focusables = modalDialogRef.current.querySelectorAll(MODAL_FOCUSABLE_SELECTOR);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
            return;
          }
          if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
            return;
          }
        }
      }

      const tag = (e.target?.tagName || '').toLowerCase();
      const isInput =
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        e.target?.isContentEditable;

      if (e.key === 'Escape') {
        if (reactionPickerOpen) {
          e.preventDefault();
          setReactionPickerOpen(false);
          setReactionAnchorRect(null);
          return;
        }
        if (threadMenuOpen) {
          e.preventDefault();
          setThreadMenuOpen(false);
          return;
        }
        if (mentionState) {
          e.preventDefault();
          setMentionState(null);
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
          handleGoPrevThread();
        } else if (e.key === 'ArrowRight' && hasNextThread) {
          e.preventDefault();
          handleGoNextThread();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isGuest,
    reactionPickerOpen,
    threadMenuOpen,
    mentionState,
    editingCommentId,
    isEditingThread,
    hasPrevThread,
    hasNextThread,
    handleGoPrevThread,
    handleGoNextThread,
    onClose,
  ]);

  // Handler scroll untuk garis progres baca 2px (GPU scaleX, zero re-render)
  const handleBodyScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    const bar = readingProgressRef.current;
    if (!el || !bar) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    const ratio = maxScroll > 20 ? Math.min(1, Math.max(0, el.scrollTop / maxScroll)) : 0;
    bar.style.transform = `scaleX(${ratio})`;
  }, []);

  const badgeSpec = useMemo(() => getThreadBadgeSpec(thread), [thread]);
  const editedCommentIdSet = useMemo(() => new Set(editedCommentIds), [editedCommentIds]);

  const authorInfo = useMemo(
    () =>
      resolveAuthorProfile(thread?.author_email, thread?.author_name, {
        isAnonymous: isThreadAnonymous,
      }),
    [resolveAuthorProfile, thread?.author_email, thread?.author_name, isThreadAnonymous]
  );

  const canOpenThreadAuthorProfile = Boolean(
    typeof onOpenProfile === 'function' && (!isThreadAnonymous || isAdmin)
  );

  const handleOpenThreadAuthorProfile = useCallback(
    (e) => {
      if (!canOpenThreadAuthorProfile) return;
      e?.stopPropagation();
      onOpenProfile({
        email: isThreadAnonymous && !isAdmin ? '' : threadAuthorEmail,
        nama: authorInfo.realName || authorInfo.displayName,
        displayName: authorInfo.displayName,
        avatar_url: isThreadAnonymous && !isAdmin ? '' : authorInfo.avatarUrl || '',
        isAnonymous: isThreadAnonymous,
      });
    },
    [
      canOpenThreadAuthorProfile,
      onOpenProfile,
      isThreadAnonymous,
      isAdmin,
      threadAuthorEmail,
      authorInfo,
    ]
  );

  const upvoteList = Array.isArray(thread?.upvotes) ? thread.upvotes : [];
  const isUpvoted =
    !isGuest && upvoteList.some((em) => normalizeEmail(em) === normalizedUserEmail);

  const { activeReactionPills, reactionMetaByKey } = useMemo(() => {
    const activePills = [];
    const byKey = {};

    REACTION_ITEMS.forEach((item) => {
      const rawList = Array.isArray(reactionsMap?.[item.key]) ? reactionsMap[item.key] : [];
      const uniqueNormalized = Array.from(
        new Set(rawList.map((em) => normalizeEmail(em)).filter(Boolean))
      );
      const count = uniqueNormalized.length;
      const isMine =
        !isGuest && Boolean(normalizedUserEmail) && uniqueNormalized.includes(normalizedUserEmail);

      const reactorNames = uniqueNormalized.map((em) => {
        if (normalizedUserEmail && em === normalizedUserEmail) return 'Anda';
        const resolved = resolveAuthorProfile(em, '', { isAnonymous: false });
        const cleanName = sanitizeModalInput(resolved?.displayName || 'Anggota', 50, false);
        return cleanName && !cleanName.includes('@') ? cleanName : 'Anggota';
      });

      const tooltipText =
        reactorNames.length === 0
          ? item.label
          : reactorNames.length <= 4
          ? `${item.label}: ${reactorNames.join(', ')}`
          : `${item.label}: ${reactorNames.slice(0, 4).join(', ')} +${
              reactorNames.length - 4
            } lainnya`;

      const entry = {
        ...item,
        count,
        isMine,
        reactorNames,
        tooltipText,
      };

      byKey[item.key] = entry;
      if (count > 0) {
        activePills.push(entry);
      }
    });

    return { activeReactionPills: activePills, reactionMetaByKey: byKey };
  }, [reactionsMap, isGuest, normalizedUserEmail, resolveAuthorProfile]);

  const handleToggleReactionPicker = useCallback(() => {
    setReactionPickerOpen((prev) => {
      if (prev) {
        setReactionAnchorRect(null);
        return false;
      }
      const rect = reactionPickerRef.current?.getBoundingClientRect() || null;
      setReactionAnchorRect(rect);
      return true;
    });
  }, []);

  const handleClickReaction = useCallback(
    (reactionKey) => {
      if (!isOnline) {
        notifyAlert?.('Offline. Coba lagi saat online.', 'warning');
        return;
      }
      triggerHaptic(10);
      setReactionPickerOpen(false);
      setReactionAnchorRect(null);
      onToggleReaction?.(thread.id, reactionKey);
    },
    [isOnline, notifyAlert, onToggleReaction, thread?.id]
  );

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

  // Prioritaskan saran @mention dari peserta non-anonim yang sudah terlibat di thread ini
  const threadParticipantHandles = useMemo(() => {
    const set = new Set();
    if (thread && !thread.is_anonymous) {
      const h = deriveMentionHandle(
        authorInfo.displayName,
        thread.author_email,
        false,
        mentionDirectory
      );
      if (h) set.add(h.toLowerCase());
    }
    comments.forEach((c) => {
      if (c?.is_anonymous) return;
      const prof = resolveAuthorProfile(c.author_email, c.author_name, { isAnonymous: false });
      const h = deriveMentionHandle(prof.displayName, c.author_email, false, mentionDirectory);
      if (h) set.add(h.toLowerCase());
    });
    return set;
  }, [thread, authorInfo.displayName, comments, resolveAuthorProfile, mentionDirectory]);

  const filteredMentions = useMemo(() => {
    if (!mentionState) return [];
    const source = mentionDirectory?.candidates || mentionCandidates || [];
    return filterMentionCandidates(source, mentionState.query, 6, {
      priorityHandles: threadParticipantHandles,
    });
  }, [mentionState, mentionDirectory, mentionCandidates, threadParticipantHandles]);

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
      const { nextText, nextCursor } = insertMentionAtCursor(
        replyText,
        mentionState.endIndex,
        candidate
      );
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
    setThreadMenuOpen(false);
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
    if (!isOnline) {
      notifyAlert?.('Offline. Perubahan tersimpan sementara, coba lagi saat online.', 'warning');
      return;
    }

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
      if (!isOnline) {
        notifyAlert?.('Offline. Simpan saat koneksi aktif.', 'warning');
        return;
      }
      setSavingCommentEdit(true);
      try {
        const ok = await onSaveEditComment(comment, editingCommentText);
        if (ok && isMountedRef.current) {
          const cidStr = String(comment.id);
          setEditedCommentIds((prev) => {
            if (prev.includes(cidStr)) return prev;
            const next = [cidStr, ...prev].slice(0, 200);
            writeStorageJson(EDITED_COMMENTS_STORAGE_KEY, next);
            return next;
          });
          setEditingCommentId(null);
          setEditingCommentText('');
        }
      } finally {
        if (isMountedRef.current) setSavingCommentEdit(false);
      }
    },
    [savingCommentEdit, isOnline, notifyAlert, onSaveEditComment, editingCommentText]
  );

  // Handlers Balas & Kutip Komentar
  const handleReplyToComment = useCallback(
    (comment, displayName) => {
      const isAnon = Boolean(comment.is_anonymous);
      const handle = deriveMentionHandle(
        displayName,
        comment.author_email,
        isAnon,
        mentionDirectory
      );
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
    },
    [mentionDirectory]
  );

  const handleQuoteComment = useCallback(
    (comment, displayName) => {
      const isAnon = Boolean(comment.is_anonymous);
      const quoted = formatBlockquoteSnippet(comment.konten || '');
      if (!quoted) return;
      const handle = deriveMentionHandle(
        displayName,
        comment.author_email,
        isAnon,
        mentionDirectory
      );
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
    },
    [mentionDirectory]
  );

  const handleSubmitReply = async (e) => {
    e?.preventDefault();
    if (sendingReplyRef.current || sendingReply) return;

    if (isGuest) {
      onClose();
      requireLogin?.('forum', 'Masuk untuk mengirim balasan.');
      return;
    }

    if (!isOnline) {
      notifyAlert?.('Offline. Draf balasan tersimpan lokal.', 'warning');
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
        triggerHaptic(10);
        setReplyText('');
        setReplyTarget(null);
        setIsAnonymousReply(false);
        setMentionState(null);
        setReplyTab('write');
        writeScopedReplyDraft(normalizedUserEmail, thread.id, '');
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

  const supportLabel =
    upvoteList.length === 0 ? 'Belum ada dukungan' : `${upvoteList.length} dukungan`;

  const canOpenSolutionAuthorProfile = Boolean(
    officialSolutionComment &&
      officialSolutionAuthor &&
      typeof onOpenProfile === 'function' &&
      (!officialSolutionComment.is_anonymous || isAdmin)
  );

  const handleOpenSolutionAuthorProfile = (e) => {
    if (!canOpenSolutionAuthorProfile || !officialSolutionComment || !officialSolutionAuthor) {
      return;
    }
    e.stopPropagation();
    const isAnon = Boolean(officialSolutionComment.is_anonymous);
    onOpenProfile({
      email: isAnon && !isAdmin ? '' : normalizeEmail(officialSolutionComment.author_email),
      nama: officialSolutionAuthor.realName || officialSolutionAuthor.displayName,
      displayName: officialSolutionAuthor.displayName,
      avatar_url: isAnon && !isAdmin ? '' : officialSolutionAuthor.avatarUrl || '',
      isAnonymous: isAnon,
    });
  };

  const prevTooltip = hasPrevThread
    ? prevThreadTitle
      ? `Sebelumnya: ${prevThreadTitle.slice(0, 64)}${prevThreadTitle.length > 64 ? '…' : ''}`
      : 'Diskusi sebelumnya'
    : 'Tidak ada diskusi sebelumnya';
  const nextTooltip = hasNextThread
    ? nextThreadTitle
      ? `Berikutnya: ${nextThreadTitle.slice(0, 64)}${nextThreadTitle.length > 64 ? '…' : ''}`
      : 'Diskusi berikutnya'
    : 'Tidak ada diskusi berikutnya';

  const replyLen = replyText.length;
  const isReplyReady = Boolean(replyText.trim()) && !sendingReply && isOnline;
  const counterColorCls =
    replyLen > 2950
      ? 'text-[var(--status-danger-text)] font-extrabold'
      : replyLen > 2700
      ? 'text-[var(--status-warning-text)] font-bold'
      : 'text-[var(--text-muted)] font-semibold';

  const safeRelatedThreads = Array.isArray(relatedThreads) ? relatedThreads.slice(0, 3) : [];

  // Popover reaction picker (+) dirender lewat Portal (z-[60]) agar aman di layar 360px & bebas clip scroll
  const reactionPickerPortal =
    reactionPickerOpen &&
    createPortal(
      <div
        ref={reactionPopoverRef}
        role="menu"
        aria-label="Pilih reaksi emoji"
        onClick={(e) => e.stopPropagation()}
        style={(() => {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const estWidth = Math.min(256, vw - 24);
          const estHeight = 48;
          if (!reactionAnchorRect) {
            return {
              left: '50%',
              bottom: '84px',
              transform: 'translateX(-50%)',
              maxWidth: 'calc(100vw - 1.5rem)',
            };
          }
          const clampedLeft = Math.max(
            12,
            Math.min(vw - estWidth - 12, reactionAnchorRect.left)
          );
          const showBelow = reactionAnchorRect.top < estHeight + 16;
          const topPx = showBelow
            ? Math.min(vh - estHeight - 12, reactionAnchorRect.bottom + 6)
            : Math.max(12, reactionAnchorRect.top - estHeight - 6);
          return {
            left: `${Math.round(clampedLeft)}px`,
            top: `${Math.round(topPx)}px`,
            maxWidth: 'calc(100vw - 1.5rem)',
          };
        })()}
        className="surface-overlay fixed px-2 py-1.5 rounded-2xl flex items-center gap-1 overflow-x-auto no-scrollbar z-[60] animate-scale-fade"
      >
        {REACTION_ITEMS.map((item) => {
          const meta = reactionMetaByKey[item.key];
          const active = Boolean(meta?.isMine);
          return (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              aria-pressed={active}
              aria-label={meta?.tooltipText || item.label}
              title={meta?.tooltipText || item.label}
              onClick={() => handleClickReaction(item.key)}
              className={`w-9 h-9 rounded-xl text-base inline-flex items-center justify-center shrink-0 transition-transform duration-150 hover:scale-110 active:scale-95 cursor-pointer ${
                active
                  ? 'bg-[var(--accent-royal-soft)] ring-1 ring-[var(--accent-royal)]'
                  : 'hover:bg-[var(--surface-sub)]'
              }`}
            >
              {item.emoji}
            </button>
          );
        })}
      </div>,
      document.body
    );

  return (
    <>
      {createPortal(
        <div
          ref={modalBackdropRef}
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
          className="fixed inset-0 z-50 portal-modal-backdrop flex items-end sm:items-center justify-center p-0 sm:p-5 animate-fade-in"
        >
          <div
            ref={modalDialogRef}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            className="surface-overlay glow-rim-modal w-full max-w-3xl h-[100dvh] sm:h-auto sm:max-h-[90dvh] rounded-none sm:rounded-3xl flex flex-col overflow-hidden animate-sheet-up sm:animate-card-enter focus:outline-none"
          >
            {/* Garis Aksen Semantik */}
            <div
              aria-hidden="true"
              className={`h-[2.5px] w-full bg-gradient-to-r ${topAccentLine} shrink-0`}
            />

            {/* STICKY HEADER (dengan safe-area top pada layar mobile penuh) */}
            <div className="px-3.5 sm:px-5 py-2.5 sm:py-3 pt-safe border-b border-[var(--border-widget)] bg-transparent flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                <div className="inline-flex items-center rounded-full bg-[var(--surface-sub)] border border-[var(--border-widget)] p-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleGoPrevThread}
                    disabled={!hasPrevThread}
                    aria-label={prevTooltip}
                    title={prevTooltip}
                    className="w-9 h-9 sm:w-8 sm:h-8 rounded-full text-[var(--text-primary)] hover:bg-[var(--bg-muted)] hover:text-[var(--accent-royal)] disabled:opacity-35 disabled:pointer-events-none flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={handleGoNextThread}
                    disabled={!hasNextThread}
                    aria-label={nextTooltip}
                    title={nextTooltip}
                    className="w-9 h-9 sm:w-8 sm:h-8 rounded-full text-[var(--text-primary)] hover:bg-[var(--bg-muted)] hover:text-[var(--accent-royal)] disabled:opacity-35 disabled:pointer-events-none flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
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
                  className={`text-[10.5px] font-bold px-2.5 py-0.5 rounded-full border shrink-0 max-w-[180px] sm:max-w-[260px] truncate ${badgeSpec.styleCls}`}
                >
                  {badgeSpec.breadcrumbLabel}
                </span>

                <span className="badge-indigo text-[10.5px] font-extrabold px-2 py-0.5 rounded-full shrink-0 tabular-nums">
                  {badgeSpec.semesterLabel}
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
                className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Garis Progres Baca 2px */}
            <div aria-hidden="true" className="reading-progress-track shrink-0">
              <div
                ref={readingProgressRef}
                style={{ transform: 'scaleX(0)' }}
                className="reading-progress-fill"
              />
            </div>

            {/* SCROLLABLE BODY */}
            <div
              ref={scrollContainerRef}
              onScroll={handleBodyScroll}
              className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-4 bg-transparent"
            >
              <div key={thread.id} className="space-y-4 animate-fade-in">
                {/* Post Utama */}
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
                        previewName={authorInfo.displayName}
                        enablePreview
                        isAnonymous={isThreadAnonymous}
                        className="w-10 h-10 rounded-full object-cover border border-[var(--border-solid)] bg-[var(--surface-1)] shrink-0"
                        fallback={
                          <span className="w-10 h-10 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-xs font-extrabold inline-flex items-center justify-center shrink-0">
                            {getInitials(authorInfo.displayName)}
                          </span>
                        }
                      />
                    )}
                    {comments.length > 0 && (
                      <div
                        aria-hidden="true"
                        className="w-[2px] flex-1 min-h-[24px] mt-2 rounded-full bg-[var(--accent-royal-border)]"
                      />
                    )}
                  </div>

                  <div className="flex-1 min-w-0 space-y-3 pb-2">
                    {/* Baris Author & Menu Moderasi (⋮, z-[60], Origin Aware Menu) */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {canOpenThreadAuthorProfile ? (
                            <button
                              type="button"
                              onClick={handleOpenThreadAuthorProfile}
                              aria-label={`Lihat profil ${authorInfo.displayName}`}
                              className="text-sm font-extrabold text-[var(--text-primary)] hover:text-[var(--accent-royal)] hover:underline truncate transition-colors duration-150 cursor-pointer text-left"
                            >
                              {authorInfo.displayName}
                            </button>
                          ) : (
                            <span className="text-sm font-extrabold text-[var(--text-primary)] truncate">
                              {authorInfo.displayName}
                            </span>
                          )}
                          {isThreadAnonymous && isAdmin && authorInfo.realName && (
                            <button
                              type="button"
                              onClick={handleOpenThreadAuthorProfile}
                              title={`Identitas asli (Moderasi Admin): ${authorInfo.realName}`}
                              className="badge-danger inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0 cursor-pointer"
                            >
                              <ShieldCheck className="w-3 h-3" />
                              <span>Asli: {authorInfo.realName}</span>
                            </button>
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
                          {isThreadEdited && <span className="ml-1 italic">(diedit)</span>}
                        </p>
                      </div>

                      {hasThreadMenuActions && !isEditingThread && (
                        <div ref={threadMenuRef} className="relative shrink-0">
                          <button
                            type="button"
                            aria-expanded={threadMenuOpen}
                            aria-haspopup="menu"
                            aria-label="Opsi diskusi"
                            title="Opsi diskusi"
                            onClick={() => setThreadMenuOpen((prev) => !prev)}
                            className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>

                          {threadMenuOpen && (
                            <div
                              role="menu"
                              className="surface-overlay absolute right-0 mt-1.5 w-44 rounded-2xl p-1.5 z-[60] menu-origin-tr"
                            >
                              {canEditThread && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={handleStartEditThread}
                                  className="w-full min-h-[40px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5 text-[var(--status-warning-text)]" />
                                  <span>Edit</span>
                                </button>
                              )}

                              {isAdmin && (
                                <>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={!isOnline}
                                    onClick={() => {
                                      setThreadMenuOpen(false);
                                      onTogglePin(thread);
                                    }}
                                    className="w-full min-h-[40px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer disabled:opacity-50"
                                  >
                                    <Pin className="w-3.5 h-3.5 text-[var(--accent-royal)]" />
                                    <span>{thread.is_pinned ? 'Lepas Semat' : 'Sematkan'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={!isOnline}
                                    onClick={() => {
                                      setThreadMenuOpen(false);
                                      onToggleLock(thread);
                                    }}
                                    className="w-full min-h-[40px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--surface-sub)] text-left transition-colors duration-150 cursor-pointer disabled:opacity-50"
                                  >
                                    {thread.is_locked ? (
                                      <Unlock className="w-3.5 h-3.5 text-[var(--status-warning-text)]" />
                                    ) : (
                                      <Lock className="w-3.5 h-3.5 text-[var(--status-warning-text)]" />
                                    )}
                                    <span>{thread.is_locked ? 'Buka Kunci' : 'Kunci'}</span>
                                  </button>
                                </>
                              )}

                              {canDeleteThread && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={!isOnline}
                                  onClick={() => {
                                    setThreadMenuOpen(false);
                                    onRequestDeleteThread(thread);
                                  }}
                                  className="w-full min-h-[40px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] text-left transition-colors duration-150 cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>Hapus</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Konten Thread atau Form Edit Thread */}
                    {isEditingThread ? (
                      <form
                        onSubmit={handleSaveThreadChanges}
                        className="surface-sub rounded-2xl p-3.5 sm:p-4 space-y-3"
                      >
                        <div className="relative">
                          <input
                            type="text"
                            maxLength={MAX_JUDUL_LENGTH}
                            value={editJudul}
                            aria-label="Judul diskusi"
                            onChange={(e) => setEditJudul(e.target.value)}
                            placeholder="Judul diskusi..."
                            className="w-full px-3.5 py-2.5 pr-16 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150"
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
                              aria-label="Teks tebal"
                              className="btn-ghost min-h-[36px] px-2.5 py-1 text-[11px]"
                            >
                              <Bold className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleInsertEditSnippet('`', '`', 'kode')}
                              aria-label="Teks kode"
                              className="btn-ghost min-h-[36px] px-2.5 py-1 text-[11px]"
                            >
                              <Code className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleInsertEditSnippet('\n> ', '', 'kutipan')}
                              aria-label="Kutipan"
                              className="btn-ghost min-h-[36px] px-2.5 py-1 text-[11px]"
                            >
                              <Quote className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="flex items-center gap-2">
                            <div className="segmented-control p-0.5 rounded-lg grid grid-cols-2 relative">
                              <span
                                aria-hidden="true"
                                className={`absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-[var(--accent-royal)] transition-transform duration-150 pointer-events-none ${
                                  editComposerTab === 'preview' ? 'translate-x-full' : 'translate-x-0'
                                }`}
                              />
                              <button
                                type="button"
                                aria-pressed={editComposerTab === 'write'}
                                onClick={() => setEditComposerTab('write')}
                                className={`relative z-10 px-2.5 py-1 rounded-md text-[10.5px] font-extrabold transition-colors duration-150 cursor-pointer ${
                                  editComposerTab === 'write'
                                    ? 'text-white'
                                    : 'text-[var(--text-secondary)]'
                                }`}
                              >
                                Tulis
                              </button>
                              <button
                                type="button"
                                aria-pressed={editComposerTab === 'preview'}
                                onClick={() => setEditComposerTab('preview')}
                                className={`relative z-10 px-2.5 py-1 rounded-md text-[10.5px] font-extrabold inline-flex items-center justify-center gap-1 transition-colors duration-150 cursor-pointer ${
                                  editComposerTab === 'preview'
                                    ? 'text-white'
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
                          <div className="w-full min-h-[100px] p-3 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-line animate-fade-in">
                            {editKonten.trim() ? (
                              <InlineFormattedSnippet
                                text={editKonten}
                                mentionDirectory={mentionDirectory}
                              />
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
                            className="w-full p-3 bg-[var(--surface-1)] border border-[var(--border-strong)] rounded-xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)] transition-colors duration-150 animate-fade-in"
                          />
                        )}

                        {/* Edit Lampiran */}
                        <div className="p-3 rounded-xl bg-[var(--surface-1)] border border-[var(--border-widget)] space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5 tabular-nums">
                              <Paperclip className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                              <span>
                                Lampiran ({editLinks.length}/{MAX_ATTACHMENTS})
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setShowEditUploadHelper((prev) => !prev)}
                              className="btn-ghost min-h-[34px] text-[11px] px-2.5 py-1"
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
                                  className={`px-2 py-1 rounded-lg border text-[10.5px] font-bold inline-flex items-center gap-1 ${plat.badgeCls}`}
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
                                    inputMode="url"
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
                                    className={`w-full pl-8 pr-20 py-2 bg-[var(--surface-sub)] focus:bg-[var(--surface-1)] border rounded-xl text-base sm:text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 transition-colors duration-150 ${
                                      !editLinkValidation.empty && !editLinkValidation.valid
                                        ? 'border-[var(--status-danger-text)] focus:ring-[var(--status-danger-border)]'
                                        : 'border-[var(--border-strong)] focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)]'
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
                                  aria-label="Simpan lampiran"
                                  className="btn-primary min-h-[40px] px-3 py-2 text-xs shrink-0 disabled:opacity-45"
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
                                    className="btn-ghost w-10 h-10 p-0 shrink-0"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>

                              {!editLinkValidation.empty && !editLinkValidation.valid && (
                                <p className="text-[11px] font-semibold text-[var(--status-danger-text)] inline-flex items-center gap-1">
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
                                        : 'bg-[var(--surface-sub)] border-[var(--border-widget)]'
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
                                        className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--status-warning-text)] hover:bg-[var(--status-warning-bg)] transition-colors duration-150 cursor-pointer"
                                      >
                                        <Edit3 className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleRemoveEditLink(idx)}
                                        aria-label="Hapus lampiran"
                                        className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] transition-colors duration-150 cursor-pointer"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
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
                            className="btn-ghost min-h-[40px] px-3.5 py-2 text-xs"
                          >
                            Batal
                          </button>
                          <button
                            type="submit"
                            disabled={savingThreadEdit || !isOnline}
                            className="btn-success tactile-btn min-h-[40px] px-4 py-2 text-xs"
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

                        <div className="text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-line break-words select-text">
                          <FormattedText
                            text={thread.konten}
                            maxChars={10000}
                            mentionDirectory={mentionDirectory}
                            onMentionClick={onOpenProfile}
                          />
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

                    {/* Bar Aksi Utama */}
                    <div className="pt-2.5 border-t border-[var(--border-widget)] flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          aria-pressed={isUpvoted}
                          disabled={!isOnline}
                          onClick={(e) => onToggleUpvote(e, thread)}
                          title={supportLabel}
                          aria-label={
                            isUpvoted
                              ? `Batalkan dukungan (${supportLabel})`
                              : `Beri dukungan (${supportLabel})`
                          }
                          className={`min-h-[40px] sm:min-h-[38px] inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-extrabold border transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-50 ${
                            isUpvoted
                              ? `${UPVOTE_BUTTON_CLASSES.active} liquid-pop-active`
                              : UPVOTE_BUTTON_CLASSES.inactive
                          }`}
                        >
                          <ArrowBigUp
                            className={`w-4 h-4 ${isUpvoted ? 'fill-current animate-upvote-pop' : ''}`}
                          />
                          <span
                            key={upvoteList.length}
                            className="tabular-nums animate-odometer-up"
                          >
                            {upvoteList.length}
                          </span>
                        </button>

                        {activeReactionPills.map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            aria-pressed={item.isMine}
                            disabled={!isOnline}
                            aria-label={item.tooltipText}
                            title={item.tooltipText}
                            onClick={() => handleClickReaction(item.key)}
                            className={`min-h-[40px] sm:min-h-[38px] inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-extrabold border transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-50 ${
                              item.isMine
                                ? item.tintCls
                                : 'bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] text-[var(--text-primary)] border-[var(--border-widget)]'
                            }`}
                          >
                            <span>{item.emoji}</span>
                            <span className="text-[11px] tabular-nums">{item.count}</span>
                          </button>
                        ))}

                        <div ref={reactionPickerRef} className="relative">
                          <button
                            type="button"
                            aria-expanded={reactionPickerOpen}
                            aria-haspopup="menu"
                            disabled={!isOnline}
                            aria-label="Tambah reaksi emoji"
                            title="Tambah reaksi"
                            onClick={handleToggleReactionPicker}
                            className={`w-10 h-10 sm:w-9 sm:h-9 rounded-full border inline-flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-50 ${
                              reactionPickerOpen
                                ? 'badge-royal glow-density-active'
                                : 'bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--accent-royal)] border-[var(--border-widget)]'
                            }`}
                          >
                            <SmilePlus className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {typeof onToggleFollow === 'function' && (
                          <button
                            type="button"
                            aria-pressed={Boolean(isFollowed)}
                            onClick={(e) => onToggleFollow(e, thread.id)}
                            title={isFollowed ? 'Berhenti mengikuti diskusi' : 'Ikuti diskusi ini'}
                            aria-label={
                              isFollowed ? 'Berhenti mengikuti diskusi' : 'Ikuti diskusi ini'
                            }
                            className={`min-h-[40px] sm:min-h-[38px] px-3 py-1.5 rounded-full text-xs font-bold inline-flex items-center gap-1 transition-colors duration-150 active:scale-95 cursor-pointer ${
                              isFollowed ? 'badge-royal' : 'btn-ghost'
                            }`}
                          >
                            {isFollowed ? (
                              <BellRing className="w-3.5 h-3.5" />
                            ) : (
                              <Bell className="w-3.5 h-3.5" />
                            )}
                            <span className="hidden sm:inline">
                              {isFollowed ? 'Mengikuti' : 'Ikuti'}
                            </span>
                          </button>
                        )}

                        <button
                          type="button"
                          aria-pressed={Boolean(isBookmarked)}
                          onClick={(e) => onToggleBookmark(e, thread.id)}
                          title={isBookmarked ? 'Hapus dari tersimpan' : 'Simpan diskusi'}
                          aria-label={isBookmarked ? 'Hapus dari tersimpan' : 'Simpan diskusi'}
                          className={`min-h-[40px] sm:min-h-[38px] px-3 py-1.5 rounded-full text-xs font-bold inline-flex items-center gap-1 transition-colors duration-150 active:scale-95 cursor-pointer ${
                            isBookmarked
                              ? 'badge-warning liquid-pop-active liquid-pop-amber'
                              : 'btn-ghost'
                          }`}
                        >
                          <Bookmark
                            className={`w-3.5 h-3.5 ${
                              isBookmarked ? 'fill-current animate-bookmark-pop' : ''
                            }`}
                          />
                          <span className="hidden sm:inline">
                            {isBookmarked ? 'Tersimpan' : 'Simpan'}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => onShareThreadInfo(e, thread)}
                          title="Bagikan diskusi"
                          aria-label="Bagikan diskusi"
                          className="btn-ghost min-h-[40px] sm:min-h-[38px] px-3 py-1.5 rounded-full text-xs active:scale-95"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">Bagikan</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </section>

                {/* Bagian Balasan + Blok Jawaban Terpilih */}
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
                          className={`min-h-[36px] px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors duration-150 cursor-pointer tabular-nums ${
                            onlyAgreedComments ? 'badge-success' : 'btn-ghost'
                          }`}
                        >
                          Disetujui ({agreedOrSolvedCount})
                        </button>
                      )}

                      <div className="inline-flex items-center gap-1 min-h-[36px] bg-[var(--surface-sub)] border border-[var(--border-widget)] rounded-full px-2.5 py-1">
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

                  {officialSolutionComment && officialSolutionAuthor && (
                    <div className="rounded-2xl p-3.5 sm:p-4 pl-4 sm:pl-5 bg-[var(--status-success-bg)] border border-[var(--status-success-border)] glow-accent-left glow-stripe-emerald space-y-2.5 animate-fade-in">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--status-success-border)]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-6 h-6 rounded-lg bg-[#059669] text-white inline-flex items-center justify-center shrink-0">
                            <ShieldCheck className="w-3.5 h-3.5" />
                          </span>
                          <span className="text-xs font-extrabold text-[var(--status-success-text)]">
                            Jawaban Terverifikasi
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
                          className="text-[11px] font-bold text-[var(--status-success-text)] hover:underline cursor-pointer"
                        >
                          Ke alur
                        </button>
                      </div>

                      <div className="flex items-start gap-2.5">
                        {officialSolutionComment.is_anonymous ? (
                          <span
                            title={officialSolutionAuthor.displayName}
                            className="w-7 h-7 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--status-success-border)] inline-flex items-center justify-center shrink-0 mt-0.5"
                          >
                            <EyeOff className="w-3.5 h-3.5" />
                          </span>
                        ) : (
                          <SafeAvatar
                            src={officialSolutionAuthor.avatarUrl}
                            alt={officialSolutionAuthor.displayName}
                            className="w-7 h-7 rounded-full object-cover border border-[var(--status-success-border)] bg-[var(--surface-1)] shrink-0 mt-0.5"
                            fallback={
                              <span className="w-7 h-7 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-[10px] font-extrabold inline-flex items-center justify-center shrink-0 mt-0.5">
                                {getInitials(officialSolutionAuthor.displayName)}
                              </span>
                            }
                          />
                        )}
                        <div className="flex-1 min-w-0 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {canOpenSolutionAuthorProfile ? (
                              <button
                                type="button"
                                onClick={handleOpenSolutionAuthorProfile}
                                aria-label={`Lihat profil ${officialSolutionAuthor.displayName}`}
                                className="text-xs font-extrabold text-[var(--text-primary)] hover:text-[var(--accent-royal)] hover:underline truncate transition-colors duration-150 cursor-pointer text-left"
                              >
                                {officialSolutionAuthor.displayName}
                              </button>
                            ) : (
                              <span className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                                {officialSolutionAuthor.displayName}
                              </span>
                            )}
                            {officialSolutionComment.is_anonymous &&
                              isAdmin &&
                              officialSolutionAuthor.realName && (
                                <button
                                  type="button"
                                  onClick={handleOpenSolutionAuthorProfile}
                                  title={`Identitas asli (Moderasi Admin): ${officialSolutionAuthor.realName}`}
                                  className="badge-danger inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0 cursor-pointer"
                                >
                                  <ShieldCheck className="w-2.5 h-2.5" />
                                  <span>{officialSolutionAuthor.realName}</span>
                                </button>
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
                          <div className="text-[13px] sm:text-[13.5px] text-[var(--text-primary)] leading-relaxed whitespace-pre-line break-words select-text">
                            <FormattedText
                              text={officialSolutionComment.konten}
                              maxChars={900}
                              mentionDirectory={mentionDirectory}
                              onMentionClick={onOpenProfile}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {commentTree.length === 0 ? (
                    <div className="surface-sub rounded-xl empty-line-compact px-3.5 border-dashed border-[var(--border-strong)]">
                      <span className="inline-flex items-center gap-1.5">
                        <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        <span>
                          {onlyAgreedComments
                            ? 'Belum ada jawaban yang disetujui.'
                            : 'Belum ada balasan.'}
                        </span>
                      </span>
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
                          isOnline={isOnline}
                          normalizedUserEmail={normalizedUserEmail}
                          isAdmin={isAdmin}
                          solutionCommentId={solutionCommentId}
                          topAgreedCommentId={topAgreedCommentId}
                          localAgrees={localAgrees}
                          votingThreadId={votingThreadId}
                          editingCommentId={editingCommentId}
                          editingCommentText={editingCommentText}
                          savingCommentEdit={savingCommentEdit}
                          editedCommentIdSet={editedCommentIdSet}
                          mentionDirectory={mentionDirectory}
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
                          onOpenProfile={onOpenProfile}
                        />
                      ))}
                    </div>
                  )}
                </section>

                {/* Diskusi Terkait Deterministik (Non-AI — Feature-Flagged smart_recommendations) */}
                {safeRelatedThreads.length > 0 && typeof onSelectRelatedThread === 'function' && (
                  <section className="pt-2 border-t border-[var(--border-widget)] space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-extrabold text-[var(--text-primary)]">
                      <Sparkles className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                      <span>Diskusi Terkait</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {safeRelatedThreads.map((rel) => {
                        const relSpec = getThreadBadgeSpec(rel);
                        return (
                          <button
                            key={rel.id}
                            type="button"
                            onClick={() => onSelectRelatedThread(rel)}
                            className="surface-sub hover:border-[var(--accent-royal-border)] p-2.5 rounded-xl text-left space-y-1 transition-colors duration-150 cursor-pointer"
                          >
                            <p className="text-xs font-extrabold text-[var(--text-primary)] line-clamp-2 leading-snug">
                              {rel.judul}
                            </p>
                            <p className="text-[10.5px] text-[var(--text-muted)] truncate">
                              {relSpec.breadcrumbLabel} · {relSpec.semesterLabel}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
            </div>

            {/* STICKY FOOTER COMPOSER BALASAN (dengan safe-area bottom untuk gesture bar) */}
            <div
              className={`px-3.5 sm:px-5 py-3 pb-safe border-t shrink-0 space-y-2 transition-colors duration-150 ${
                isAnonymousReply
                  ? 'border-[#6366F1]/50 bg-[#F5F6FF] dark:bg-[#141936]'
                  : 'border-[var(--border-widget)] bg-[var(--surface-sub)]'
              }`}
            >
              {!isOnline && (
                <div className="badge-warning px-3 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1.5">
                  <WifiOff className="w-3.5 h-3.5 shrink-0" />
                  <span>Offline. Draf balasan tersimpan lokal.</span>
                </div>
              )}

              {typingNamesList.length > 0 && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--accent-cyan)] animate-fade-in"
                >
                  <Sparkles className="w-3.5 h-3.5" />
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
                  <span>Diskusi dikunci.</span>
                </div>
              ) : (
                <form onSubmit={handleSubmitReply} className="space-y-2">
                  {(replyTarget || isAnonymousReply) && (
                    <div className="flex flex-wrap items-center gap-2">
                      {replyTarget && (
                        <div className="badge-royal inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full text-[11px] max-w-full">
                          <CornerDownRight className="w-3 h-3 shrink-0" />
                          <span className="font-extrabold truncate">
                            Membalas {replyTarget.authorName}
                          </span>
                          <button
                            type="button"
                            onClick={() => setReplyTarget(null)}
                            aria-label="Batalkan target balasan"
                            className="w-6 h-6 rounded-full hover:bg-[var(--surface-1)] flex items-center justify-center cursor-pointer shrink-0 transition-colors duration-150"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      )}

                      {isAnonymousReply && (
                        <span className="badge-indigo inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-extrabold animate-fade-in">
                          <EyeOff className="w-3 h-3" />
                          <span>Mode anonim aktif</span>
                        </span>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleInsertReplySnippet('**', '**', 'teks')}
                        aria-label="Teks tebal"
                        className="btn-ghost min-h-[34px] px-2.5 py-1 text-[11px]"
                      >
                        <Bold className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertReplySnippet('`', '`', 'kode')}
                        aria-label="Teks kode"
                        className="btn-ghost min-h-[34px] px-2.5 py-1 text-[11px]"
                      >
                        <Code className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertReplySnippet('\n> ', '', 'kutipan')}
                        aria-label="Kutipan"
                        className="btn-ghost min-h-[34px] px-2.5 py-1 text-[11px]"
                      >
                        <Quote className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInsertReplySnippet('@', '', '')}
                        className="btn-ghost min-h-[34px] px-2.5 py-1 text-[11px]"
                      >
                        @Mention
                      </button>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={isAnonymousReply}
                        onClick={() => {
                          triggerHaptic(8);
                          setIsAnonymousReply((prev) => !prev);
                        }}
                        className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-extrabold border inline-flex items-center gap-1 transition-colors duration-150 active:scale-95 cursor-pointer ${
                          isAnonymousReply
                            ? 'bg-[#4F46E5] text-white border-[#6366F1] dark:bg-[#1B1F44] dark:text-[#A5B4FC] dark:border-[#6366F1] toggle-squash-active'
                            : 'bg-[var(--surface-1)] text-[var(--text-secondary)] border-[var(--border-widget)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <EyeOff className="w-3 h-3" />
                        <span>Anonim</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="segmented-control p-0.5 rounded-lg grid grid-cols-2 relative">
                        <span
                          aria-hidden="true"
                          className={`absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-[var(--accent-royal)] transition-transform duration-150 pointer-events-none ${
                            replyTab === 'preview' ? 'translate-x-full' : 'translate-x-0'
                          }`}
                        />
                        <button
                          type="button"
                          aria-pressed={replyTab === 'write'}
                          onClick={() => setReplyTab('write')}
                          className={`relative z-10 px-2.5 py-1 rounded-md text-[10.5px] font-extrabold transition-colors duration-150 cursor-pointer ${
                            replyTab === 'write'
                              ? 'text-white'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          Tulis
                        </button>
                        <button
                          type="button"
                          aria-pressed={replyTab === 'preview'}
                          onClick={() => setReplyTab('preview')}
                          className={`relative z-10 px-2.5 py-1 rounded-md text-[10.5px] font-extrabold inline-flex items-center justify-center gap-1 transition-colors duration-150 cursor-pointer ${
                            replyTab === 'preview'
                              ? 'text-white'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          <Eye className="w-2.5 h-2.5" />
                          <span>Pratinjau</span>
                        </button>
                      </div>

                      <span className={`text-[10px] tabular-nums transition-colors duration-150 ${counterColorCls}`}>
                        {replyLen}/{MAX_COMMENT_LENGTH}
                      </span>
                    </div>
                  </div>

                  {mentionState && filteredMentions.length > 0 && replyTab === 'write' && (
                    <div className="surface-overlay relative z-[60] rounded-xl overflow-hidden animate-scale-fade">
                      <div className="px-3 py-1 bg-[var(--surface-sub)] border-b border-[var(--border-widget)] text-[10px] font-bold text-[var(--text-muted)]">
                        Pilih Anggota
                      </div>
                      <div
                        role="listbox"
                        aria-label="Daftar saran mention"
                        className="max-h-40 overflow-y-auto divide-y divide-[var(--border-widget)]"
                      >
                        {filteredMentions.map((cand, idx) => {
                          const active = idx === mentionActiveIdx;
                          const candLabel = cand.shortLabel || cand.nama || cand.label;
                          return (
                            <button
                              key={cand.handle}
                              type="button"
                              role="option"
                              aria-selected={active}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                handleSelectReplyMention(cand);
                              }}
                              className={`w-full min-h-[40px] px-3 py-1.5 text-left flex items-center justify-between gap-2 transition-colors duration-150 cursor-pointer ${
                                active
                                  ? 'bg-[var(--accent-royal-soft)]'
                                  : 'hover:bg-[var(--surface-sub)]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <SafeAvatar
                                  src={cand.avatarUrl}
                                  alt={candLabel}
                                  className="w-6 h-6 rounded-full object-cover border border-[var(--border-solid)] shrink-0 bg-[var(--surface-1)]"
                                  fallback={
                                    <span className="w-6 h-6 rounded-full bg-[#0F172A] text-[#38BDF8] text-[9px] font-extrabold inline-flex items-center justify-center shrink-0">
                                      {getInitials(candLabel)}
                                    </span>
                                  }
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="text-xs font-extrabold text-[var(--text-primary)] truncate">
                                      {candLabel}
                                    </span>
                                    {cand.role && cand.role !== 'Anggota' && (
                                      <span
                                        className={`text-[9px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0 ${
                                          cand.isMod ? 'badge-danger' : 'badge-indigo'
                                        }`}
                                      >
                                        {cand.role}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                              <span className="badge-royal text-[10.5px] font-bold px-2 py-0.5 rounded-full shrink-0">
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
                      <div
                        key="reply-preview"
                        className={`flex-1 min-h-[52px] max-h-32 overflow-y-auto p-3 bg-[var(--surface-1)] border rounded-2xl text-xs sm:text-sm text-[var(--text-secondary)] whitespace-pre-line animate-fade-in ${
                          isAnonymousReply
                            ? 'border-[#6366F1] ring-1 ring-[#6366F1]/35'
                            : 'border-[var(--border-strong)]'
                        }`}
                      >
                        {replyText.trim() ? (
                          <FormattedText
                            text={replyText}
                            maxChars={3000}
                            mentionDirectory={mentionDirectory}
                          />
                        ) : (
                          <span className="text-xs text-[var(--text-muted)]">Kosong.</span>
                        )}
                      </div>
                    ) : (
                      <textarea
                        key="reply-write"
                        ref={replyTextareaRef}
                        rows="2"
                        enterKeyHint="send"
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
                            ? 'Balas sebagai Anonim...'
                            : replyTarget
                            ? `Balas ${replyTarget.authorName}...`
                            : 'Tulis balasan... (@mention)'
                        }
                        className={`flex-1 p-3 bg-[var(--surface-1)] border rounded-2xl text-base sm:text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 resize-none transition-colors duration-150 animate-fade-in ${
                          isAnonymousReply
                            ? 'border-[#6366F1] ring-1 ring-[#6366F1]/35 focus:ring-[#6366F1]/45 focus:border-[#6366F1]'
                            : 'border-[var(--border-strong)] focus:ring-[var(--accent-royal-border)] focus:border-[var(--accent-royal)]'
                        }`}
                      />
                    )}

                    <button
                      type="submit"
                      disabled={!isReplyReady}
                      className={`min-h-[44px] px-4 py-3 rounded-2xl text-xs font-extrabold shrink-0 inline-flex items-center justify-center gap-1.5 transition-colors duration-150 ${
                        isReplyReady
                          ? 'btn-primary tactile-btn'
                          : 'bg-[var(--bg-muted)] text-[var(--text-muted)] border border-[var(--border-solid)] cursor-not-allowed'
                      }`}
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
      )}
      {reactionPickerPortal}
    </>
  );
}