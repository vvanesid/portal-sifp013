import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  PORTAL_IDENTITY,
  SAFE_ACCESS_DENIED_MESSAGES,
  formatTanggalIndo,
  getUpcomingAcademicMilestones,
  normalizeEmail,
  resolveCanonicalDisplayName,
  resolveEffectiveJadwalStatus,
  sanitizeAvatarUrl,
  sanitizeHttpUrl,
  sanitizePlainText,
  shareContent,
  triggerHaptic,
} from '../utils/portalUtils';
import { isModeratorEmail } from '../utils/contributorUtils';
import {
  InlineFormattedSnippet,
  formatFullTimestamp,
  formatTimeShort,
  getAttachmentSummaryLabel,
  getInitials,
  getKategoriShortLabel,
  getKategoriStyle,
  normalizeForumCategory,
  parseAttachmentLinks,
} from '../utils/forumHelpers';
import SafeAvatar from './SafeAvatar';
import {
  ArrowBigUp,
  ArrowRight,
  Ban,
  Calendar,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  EyeOff,
  Lock,
  LogIn,
  MapPin,
  Megaphone,
  MessageSquare,
  Paperclip,
  Pin,
  Share2,
  ShieldCheck,
  Sun,
  User,
  Wifi,
  X,
} from 'lucide-react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

const VALID_PREVIEW_TYPES = new Set(['thread', 'jadwal', 'pengumuman', 'kalender']);

function normalizeEmailArray(rawArr) {
  if (!Array.isArray(rawArr)) return [];
  const unique = new Set();
  for (let i = 0; i < rawArr.length; i += 1) {
    const clean = normalizeEmail(rawArr[i]);
    if (clean) unique.add(clean);
  }
  return Array.from(unique);
}

function getSafeAttachmentItems(rawLinkLampiran) {
  const parsed = parseAttachmentLinks(rawLinkLampiran);
  if (!Array.isArray(parsed) || parsed.length === 0) return [];

  const items = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const entry = parsed[i];
    const rawUrl =
      typeof entry === 'string'
        ? entry
        : entry && typeof entry === 'object'
        ? entry.url || entry.href || entry.link || ''
        : '';
    const safeUrl = sanitizeHttpUrl(rawUrl, { httpsOnly: true });
    if (!safeUrl) continue;

    let fallbackLabel = `Lampiran ${i + 1}`;
    try {
      fallbackLabel = new URL(safeUrl).hostname.replace(/^www\./i, '');
    } catch {
      fallbackLabel = `Lampiran ${i + 1}`;
    }

    const rawLabel =
      entry && typeof entry === 'object' ? entry.label || entry.title || entry.nama || '' : '';
    const label = sanitizePlainText(rawLabel || fallbackLabel, { maxLen: 60 }) || fallbackLabel;
    items.push({ url: safeUrl, label });
    if (items.length >= 6) break;
  }
  return items;
}

function getJadwalStatusMeta(statusKelas, isOngoing, isNextClass) {
  if (statusKelas === 'Diliburkan') {
    return {
      label: 'Diliburkan',
      cls: 'badge-danger',
      icon: <Ban className="w-3 h-3 shrink-0" />,
    };
  }
  if (isOngoing) {
    return {
      label: 'Berlangsung',
      cls: 'badge-success',
      dot: true,
      icon: null,
    };
  }
  if (statusKelas === 'Online') {
    return {
      label: 'Online',
      cls: 'badge-info',
      icon: <Wifi className="w-3 h-3 shrink-0" />,
    };
  }
  if (isNextClass) {
    return {
      label: 'Berikutnya',
      cls: 'badge-royal',
      icon: null,
    };
  }
  return {
    label: statusKelas === 'Offline' ? 'Offline' : 'Terjadwal',
    cls: 'badge-indigo',
    icon: null,
  };
}

function getPengumumanPriorityCls(prioritas) {
  if (prioritas === 'Penting') return 'badge-danger';
  if (prioritas === 'Akademik') return 'badge-indigo';
  return 'badge-royal';
}

export default function QuickPreviewDrawer({
  isOpen = false,
  preview = null,
  onClose,
  onOpenFull,
  onOpenLogin,
  isGuest = false,
  isAdmin = false,
  currentUserEmail = null,
  mahasiswaMap = {},
}) {
  const backdropRef = useRef(null);
  const drawerRef = useRef(null);
  const closeBtnRef = useRef(null);
  const previousFocusRef = useRef(null);
  const backdropMouseDownRef = useRef(false);
  const historyPushedRef = useRef(false);
  const shareTimerRef = useRef(null);
  const isMountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  const swipeStateRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    lastDx: 0,
  });

  const [shareDone, setShareDone] = useState(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (shareTimerRef.current) window.clearTimeout(shareTimerRef.current);
    };
  }, []);

  const activeType = VALID_PREVIEW_TYPES.has(preview?.type) ? preview.type : null;
  const activeData = preview?.data && typeof preview.data === 'object' ? preview.data : null;
  const shouldRender = Boolean(isOpen && activeType && activeData);

  useEffect(() => {
    setShareDone(false);
  }, [preview]);

  const handleClose = useCallback(() => {
    if (drawerRef.current) {
      drawerRef.current.style.transform = '';
      drawerRef.current.style.transition = '';
    }
    onCloseRef.current?.();
  }, []);

  const handleOpenFullClick = useCallback(() => {
    handleClose();
    if (typeof onOpenFull === 'function') {
      onOpenFull(preview);
    }
  }, [handleClose, onOpenFull, preview]);

  // Body scroll lock aman, tombol Back Android, focus trap, restore focus & Escape
  useEffect(() => {
    if (!shouldRender || typeof document === 'undefined' || typeof window === 'undefined') {
      return undefined;
    }

    const currentBackdrop = backdropRef.current;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const currentHash = window.location.hash || '#beranda';
    if (!historyPushedRef.current) {
      historyPushedRef.current = true;
      window.history.pushState(
        { route: currentHash.replace(/^#/, '') || 'beranda', overlay: 'quick-preview' },
        '',
        currentHash
      );
    }

    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus({ preventScroll: true });
    }, 40);

    const handlePopState = () => {
      if (document.querySelector('[data-confirm-modal="true"], [data-avatar-lightbox="true"]')) {
        return;
      }
      historyPushedRef.current = false;
      handleClose();
    };

    const handleKeyDown = (e) => {
      if (document.querySelector('[data-confirm-modal="true"], [data-avatar-lightbox="true"]')) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
        return;
      }

      if (e.key === 'Tab' && drawerRef.current) {
        const focusables = drawerRef.current.querySelectorAll(FOCUSABLE_SELECTOR);
        if (focusables.length === 0) return;

        const first = focusables[0];
        const last = focusables[focusables.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('keydown', handleKeyDown);

      const otherModals = Array.from(
        document.querySelectorAll('[data-confirm-modal="true"], [data-portal-modal="true"]')
      ).filter((el) => el !== currentBackdrop);
      if (otherModals.length === 0) {
        document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
      }

      if (historyPushedRef.current) {
        historyPushedRef.current = false;
        if (window.history.state?.overlay === 'quick-preview') {
          window.history.replaceState(
            { route: (window.location.hash || '#beranda').replace(/^#/, '') || 'beranda' },
            '',
            window.location.hash || '#beranda'
          );
        }
      }

      if (
        previousFocusRef.current &&
        document.contains(previousFocusRef.current) &&
        typeof previousFocusRef.current.focus === 'function'
      ) {
        previousFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, [shouldRender, handleClose]);

  // Swipe kanan halus untuk menutup drawer pada perangkat sentuh
  const handleTouchStart = useCallback((e) => {
    if (e.touches.length !== 1) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    swipeStateRef.current = {
      active: true,
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      lastDx: 0,
    };
  }, []);

  const handleTouchMove = useCallback((e) => {
    const st = swipeStateRef.current;
    if (!st.active || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - st.startX;
    const dy = e.touches[0].clientY - st.startY;

    if (dx <= 0 || Math.abs(dy) > Math.abs(dx)) {
      if (st.lastDx > 0 && drawerRef.current) {
        drawerRef.current.style.transform = '';
      }
      st.lastDx = 0;
      return;
    }

    st.lastDx = Math.min(260, dx);
    if (drawerRef.current) {
      drawerRef.current.style.transition = 'none';
      drawerRef.current.style.transform = `translate3d(${Math.round(st.lastDx)}px, 0, 0)`;
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    const st = swipeStateRef.current;
    if (!st.active) return;
    st.active = false;
    const movedX = st.lastDx;
    st.lastDx = 0;

    if (drawerRef.current) {
      drawerRef.current.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
      drawerRef.current.style.transform = '';
    }

    if (movedX >= 84) {
      handleClose();
    }
  }, [handleClose]);

  // 1. Data Pratinjau Jadwal Kuliah (dengan resolveEffectiveJadwalStatus)
  const jadwalInfo = useMemo(() => {
    if (activeType !== 'jadwal' || !activeData) return null;
    const matkul = sanitizePlainText(activeData.matkul || 'Mata Kuliah', { maxLen: 140 });
    const hari = sanitizePlainText(activeData.hari || '-', { maxLen: 24 });
    const jam = sanitizePlainText(activeData.jam || '-', { maxLen: 40 });
    const dosen = sanitizePlainText(activeData.dosen || 'Belum ditentukan', { maxLen: 120 });
    const ruang = sanitizePlainText(activeData.ruang || '-', { maxLen: 60 });
    const semester = Number(activeData.semester) || null;
    const statusKelas = resolveEffectiveJadwalStatus(activeData);
    const linkCatatan = sanitizeHttpUrl(activeData.catatan_kelas || '', { httpsOnly: true });
    const textCatatan = !linkCatatan
      ? sanitizePlainText(activeData.catatan_kelas || '', { maxLen: 400, multiline: true })
      : '';
    const statusMeta = getJadwalStatusMeta(
      statusKelas,
      Boolean(preview?.isOngoing),
      Boolean(preview?.isNextClass)
    );

    return {
      matkul,
      hari,
      jam,
      dosen,
      ruang,
      semester,
      statusKelas,
      statusMeta,
      linkCatatan,
      textCatatan,
    };
  }, [activeType, activeData, preview?.isOngoing, preview?.isNextClass]);

  // 2. Data Pratinjau Pengumuman SIFP013
  const pengumumanInfo = useMemo(() => {
    if (activeType !== 'pengumuman' || !activeData) return null;
    const judul = sanitizePlainText(activeData.judul || 'Info Kelas', { maxLen: 160 });
    const isi = sanitizePlainText(activeData.isi || '', {
      maxLen: 2000,
      preserveNewlines: true,
    });
    const prioritas = ['Penting', 'Akademik', 'Info'].includes(activeData.prioritas)
      ? activeData.prioritas
      : 'Info';
    const isPinned = Boolean(activeData.is_pinned || prioritas === 'Penting');
    const linkTautan = sanitizeHttpUrl(activeData.link_tautan || activeData.link || '', {
      httpsOnly: true,
    });
    const createdAt = activeData.created_at || activeData.updatedAt || null;
    const updatedAt = activeData.updated_at || null;
    const isEdited = Boolean(
      createdAt &&
        updatedAt &&
        new Date(updatedAt).getTime() - new Date(createdAt).getTime() > 60000
    );

    return {
      judul,
      isi,
      prioritas,
      isPinned,
      linkTautan,
      createdAt,
      isEdited,
    };
  }, [activeType, activeData]);

  // 3. Data Pratinjau Kalender Akademik
  const kalenderInfo = useMemo(() => {
    if (activeType !== 'kalender' || !activeData) return null;
    const targetSemester = Number(preview?.semester) || null;
    const milestones = getUpcomingAcademicMilestones(activeData, targetSemester);
    const holidays = Array.isArray(preview?.holidays) ? preview.holidays : [];
    return {
      tahunAjaran: sanitizePlainText(activeData.tahun_ajaran || '', { maxLen: 32 }),
      milestones,
      holidays,
    };
  }, [activeType, activeData, preview?.semester, preview?.holidays]);

  // 4. Data Pratinjau Diskusi Forum (anti-enumeration & masking anonim)
  const threadInfo = useMemo(() => {
    if (activeType !== 'thread' || !activeData) return null;
    const myEmail = normalizeEmail(currentUserEmail);
    const authorEmail = normalizeEmail(activeData.author_email);
    const isAnonymous = Boolean(activeData.is_anonymous);
    const isMentionOnly = Boolean(activeData.is_mention_only);
    const mentionedEmails = normalizeEmailArray(activeData.mentioned_emails);

    const canViewPrivate =
      !isMentionOnly ||
      isAdmin ||
      (myEmail && authorEmail === myEmail) ||
      (myEmail && mentionedEmails.includes(myEmail));

    const mhs = !isAnonymous && authorEmail ? mahasiswaMap?.[authorEmail] : null;
    const authorName = isAnonymous
      ? myEmail && authorEmail === myEmail
        ? 'Anonim (Anda)'
        : 'Mahasiswa Anonim'
      : resolveCanonicalDisplayName(
          mhs
            ? {
                nickname: mhs.nickname,
                username: mhs.username,
                nama: activeData.cached_author_name || activeData.author_name || mhs.nama,
              }
            : {
                nama: activeData.cached_author_name || activeData.author_name || '',
              },
          null,
          authorEmail,
          'Mahasiswa',
          { maxLen: 80 }
        );

    const avatarUrl = isAnonymous
      ? null
      : sanitizeAvatarUrl(mhs?.avatar_url || activeData.cached_author_avatar || '') || null;

    const isModPost = !isAnonymous && isModeratorEmail(authorEmail);
    const kategori = normalizeForumCategory(activeData.kategori);
    const semester = Number(activeData.semester) || null;
    const matkul = sanitizePlainText(activeData.matkul || '', {
      maxLen: 100,
      preserveNewlines: false,
    });
    const judul = sanitizePlainText(activeData.judul || 'Diskusi Kelas', {
      maxLen: 180,
      preserveNewlines: false,
    });
    const konten = String(activeData.konten || '').slice(0, 1200);
    const upvoteCount = Array.isArray(activeData.upvotes) ? activeData.upvotes.length : 0;
    const replyCount = Math.max(0, Number(preview?.replyCount) || 0);
    const isSolved = Boolean(preview?.isSolved || activeData.solution_comment_id);
    const isPinned = Boolean(activeData.is_pinned);
    const isLocked = Boolean(activeData.is_locked);
    const attachments = getSafeAttachmentItems(activeData.link_lampiran);
    const attachmentSummary =
      attachments.length > 0 ? getAttachmentSummaryLabel(activeData.link_lampiran) : '';

    return {
      id: activeData.id,
      canViewPrivate,
      isAnonymous,
      isMentionOnly,
      isModPost,
      authorName,
      avatarUrl,
      kategori,
      semester,
      matkul,
      judul,
      konten,
      upvoteCount,
      replyCount,
      isSolved,
      isPinned,
      isLocked,
      attachments,
      attachmentSummary,
      createdAt: activeData.created_at || null,
    };
  }, [
    activeType,
    activeData,
    currentUserEmail,
    isAdmin,
    mahasiswaMap,
    preview?.replyCount,
    preview?.isSolved,
  ]);

  const handleSharePengumuman = useCallback(async () => {
    if (!pengumumanInfo) return;
    triggerHaptic(10);
    const lines = [
      `*[PENGUMUMAN ${PORTAL_IDENTITY.classSuffix} — ${pengumumanInfo.prioritas.toUpperCase()}]*`,
      `*${pengumumanInfo.judul}*`,
      '',
      pengumumanInfo.isi,
      pengumumanInfo.linkTautan ? `\nTautan: ${pengumumanInfo.linkTautan}` : null,
    ].filter(Boolean);

    const res = await shareContent({
      title: pengumumanInfo.judul,
      text: lines.join('\n'),
      url: pengumumanInfo.linkTautan || '',
    });

    if (res.ok && isMountedRef.current) {
      setShareDone(true);
      if (shareTimerRef.current) window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setShareDone(false);
      }, 1200);
    }
  }, [pengumumanInfo]);

  if (!shouldRender || typeof document === 'undefined') return null;

  const isThreadView = activeType === 'thread';
  const isJadwalView = activeType === 'jadwal';
  const isPengumumanView = activeType === 'pengumuman';
  const isKalenderView = activeType === 'kalender';

  const drawerHeading = isThreadView
    ? 'Pratinjau Diskusi'
    : isPengumumanView
    ? 'Pengumuman SIFP013'
    : isKalenderView
    ? 'Kalender Akademik'
    : 'Pratinjau Jadwal';

  const drawerSubtitle = isThreadView
    ? isGuest
      ? 'Khusus anggota kelas'
      : threadInfo?.kategori || 'Forum Kelas'
    : isPengumumanView
    ? pengumumanInfo?.prioritas || 'Info Kelas'
    : isKalenderView
    ? kalenderInfo?.tahunAjaran || `Semester ${PORTAL_IDENTITY.activeSemester}`
    : jadwalInfo?.hari
    ? `Hari ${jadwalInfo.hari}`
    : 'Jadwal Kuliah';

  const topAccentClass = isThreadView
    ? 'from-[#2563EB] via-[#38BDF8] to-[#4F46E5]'
    : isPengumumanView
    ? 'from-[#D97706] via-[#F59E0B] to-[#38BDF8]'
    : isKalenderView
    ? 'from-[#4F46E5] via-[#3B82F6] to-[#38BDF8]'
    : jadwalInfo?.statusKelas === 'Diliburkan'
    ? 'from-[#E11D48] via-[#FB7185] to-[#F59E0B]'
    : 'from-[#2563EB] via-[#3B82F6] to-[#38BDF8]';

  return createPortal(
    <div
      ref={backdropRef}
      role="dialog"
      aria-modal="true"
      aria-label={drawerHeading}
      data-portal-modal="true"
      onMouseDown={(e) => {
        backdropMouseDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (startedOnBackdrop && e.target === e.currentTarget) {
          handleClose();
        }
      }}
      className="fixed inset-0 z-50 portal-modal-backdrop flex justify-end overflow-hidden animate-fade-in"
    >
      <aside
        ref={drawerRef}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        style={{ touchAction: 'pan-y' }}
        className="surface-overlay drawer-slide-in-right relative w-full max-w-md h-[100dvh] sm:h-[calc(100dvh-2rem)] sm:m-4 sm:rounded-2xl rounded-l-2xl flex flex-col overflow-hidden pb-safe"
      >
        {/* Garis Aksen Atas Semantik */}
        <div
          aria-hidden="true"
          className={`h-[3px] w-full bg-gradient-to-r ${topAccentClass} shrink-0`}
        />

        {/* Header Drawer */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--border-widget)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl badge-info flex items-center justify-center shrink-0">
              {isThreadView ? (
                <MessageSquare className="w-4 h-4" />
              ) : isPengumumanView ? (
                <Megaphone className="w-4 h-4" />
              ) : isKalenderView ? (
                <CalendarDays className="w-4 h-4" />
              ) : (
                <Calendar className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] truncate">
                {drawerHeading}
              </h3>
              <p className="text-[11px] font-medium text-[var(--text-muted)] truncate">
                {drawerSubtitle}
              </p>
            </div>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleClose}
            aria-label="Tutup pratinjau"
            className="w-10 h-10 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Isi Drawer */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">
          {/* MODE 1: JADWAL KULIAH */}
          {isJadwalView && jadwalInfo && (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="badge-indigo text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full">
                  {jadwalInfo.hari}
                </span>
                {jadwalInfo.semester && (
                  <span className="badge-indigo text-[10.5px] font-bold px-2.5 py-0.5 rounded-full tabular-nums">
                    Semester {jadwalInfo.semester}
                  </span>
                )}
                <span
                  className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1.5 ${jadwalInfo.statusMeta.cls}`}
                >
                  {jadwalInfo.statusMeta.dot && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-success-text)] glow-dot-emerald animate-pulse" />
                  )}
                  {jadwalInfo.statusMeta.icon}
                  <span>{jadwalInfo.statusMeta.label}</span>
                </span>
              </div>

              <div className="space-y-1.5">
                <h4
                  className={`text-lg font-extrabold leading-snug ${
                    jadwalInfo.statusKelas === 'Diliburkan'
                      ? 'line-through text-[var(--text-muted)]'
                      : 'text-[var(--text-primary)]'
                  }`}
                >
                  {jadwalInfo.matkul}
                </h4>

                <div className="pill-time inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>{jadwalInfo.jam}</span>
                </div>
              </div>

              <div className="surface-sub rounded-xl p-4 space-y-3">
                <div className="flex items-start gap-2.5 text-xs sm:text-sm">
                  <User className="w-4 h-4 text-[var(--accent-cyan)] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <span className="block text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      Dosen Pengampu
                    </span>
                    <span className="font-bold text-[var(--text-primary)] break-words">
                      {jadwalInfo.dosen}
                    </span>
                  </div>
                </div>

                <div className="h-px bg-[var(--border-widget)]" />

                <div className="flex items-start gap-2.5 text-xs sm:text-sm">
                  <MapPin className="w-4 h-4 text-[var(--accent-indigo)] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <span className="block text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      Ruang Kuliah
                    </span>
                    <span className="font-bold text-[var(--text-primary)]">
                      Ruang {jadwalInfo.ruang}
                    </span>
                  </div>
                </div>
              </div>

              <div className="surface-sub rounded-xl p-4 space-y-2">
                <span className="block text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
                  Catatan / Tautan Kelas
                </span>
                {jadwalInfo.linkCatatan ? (
                  <a
                    href={jadwalInfo.linkCatatan}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="btn-outline w-full min-h-[40px] py-2 px-3 text-xs"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Buka Link Kelas</span>
                  </a>
                ) : jadwalInfo.textCatatan ? (
                  <p className="text-xs sm:text-sm text-[var(--text-secondary)] whitespace-pre-line leading-relaxed">
                    {jadwalInfo.textCatatan}
                  </p>
                ) : (
                  <p className="text-xs text-[var(--text-muted)]">Belum ada catatan tambahan.</p>
                )}
              </div>
            </>
          )}

          {/* MODE 2: PENGUMUMAN SIFP013 */}
          {isPengumumanView && pengumumanInfo && (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full ${getPengumumanPriorityCls(
                    pengumumanInfo.prioritas
                  )}`}
                >
                  {pengumumanInfo.prioritas}
                </span>
                {pengumumanInfo.isPinned && (
                  <span className="badge-royal inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                    <Pin className="w-2.5 h-2.5" />
                    <span>Disematkan</span>
                  </span>
                )}
                {pengumumanInfo.createdAt && (
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    · {formatFullTimestamp(pengumumanInfo.createdAt)}
                    {pengumumanInfo.isEdited && <span className="ml-1 italic">(diedit)</span>}
                  </span>
                )}
              </div>

              <h4 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] leading-snug">
                {pengumumanInfo.judul}
              </h4>

              <div className="surface-sub rounded-xl p-4 text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-line break-words">
                {pengumumanInfo.isi || 'Tidak ada detail tambahan.'}
              </div>

              {pengumumanInfo.linkTautan && (
                <a
                  href={pengumumanInfo.linkTautan}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="btn-outline w-full min-h-[42px] py-2 px-3.5 text-xs"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Buka Lampiran / Tautan</span>
                </a>
              )}
            </>
          )}

          {/* MODE 3: KALENDER AKADEMIK */}
          {isKalenderView && kalenderInfo && (
            <div className="space-y-4">
              {kalenderInfo.milestones.length === 0 ? (
                <div className="empty-line-compact px-1">
                  <span className="inline-flex items-center gap-1.5">
                    <CalendarDays className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                    <span>Belum ada agenda kalender akademik.</span>
                  </span>
                </div>
              ) : (
                <div className="surface-sub rounded-xl divide-y divide-[var(--border-widget)] overflow-hidden">
                  {kalenderInfo.milestones.map((m) => (
                    <div
                      key={m.id}
                      className="px-4 py-3 flex items-start justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p
                          className={`font-extrabold leading-snug ${
                            m.status === 'ended'
                              ? 'text-[var(--text-muted)] line-through'
                              : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {m.judul}
                        </p>
                        <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                          {formatTanggalIndo(`${m.mulai}T00:00:00+07:00`)}
                          {m.endDate && m.endDate !== m.mulai
                            ? ` – ${formatTanggalIndo(`${m.endDate}T00:00:00+07:00`)}`
                            : ''}{' '}
                          · {m.kategori}
                        </p>
                      </div>
                      <span
                        className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0 tabular-nums ${
                          m.status === 'live'
                            ? 'badge-success'
                            : m.status === 'ended'
                            ? 'bg-[var(--bg-muted)] text-[var(--text-muted)] border border-[var(--border-widget)]'
                            : 'badge-royal'
                        }`}
                      >
                        {m.statusLabel}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {kalenderInfo.holidays.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
                    <Sun className="w-3.5 h-3.5 text-[var(--status-warning-text)]" />
                    <span>Hari Libur / Tanggal Merah</span>
                  </div>
                  <div className="surface-sub rounded-xl divide-y divide-[var(--border-widget)] overflow-hidden">
                    {kalenderInfo.holidays.map((h) => (
                      <div
                        key={h.tanggal}
                        className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="font-bold text-[var(--text-primary)] truncate">
                          {h.keterangan}
                        </span>
                        <span className="font-mono text-[11px] font-bold text-[var(--accent-royal)] tabular-nums shrink-0">
                          {h.tanggal}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* MODE 4: DISKUSI FORUM */}
          {isThreadView && isGuest && (
            <div className="surface-sub rounded-2xl p-6 text-center space-y-3 my-auto">
              <div className="w-12 h-12 clay-icon badge-royal flex items-center justify-center mx-auto">
                <Lock className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-extrabold text-[var(--text-primary)]">
                  Diskusi Khusus Anggota
                </h4>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  Masuk untuk membaca pratinjau dan ikut berdiskusi di forum kelas.
                </p>
              </div>
              {typeof onOpenLogin === 'function' && (
                <button
                  type="button"
                  onClick={() => {
                    handleClose();
                    onOpenLogin();
                  }}
                  className="btn-primary tactile-btn min-h-[40px] px-4 py-2 text-xs rounded-full"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Masuk</span>
                </button>
              )}
            </div>
          )}

          {isThreadView && !isGuest && threadInfo && !threadInfo.canViewPrivate && (
            <div className="surface-sub rounded-2xl p-6 text-center space-y-2.5">
              <div className="w-12 h-12 rounded-2xl badge-indigo flex items-center justify-center mx-auto">
                <Lock className="w-5 h-5" />
              </div>
              <p className="text-xs font-semibold text-[var(--text-secondary)]">
                {SAFE_ACCESS_DENIED_MESSAGES.THREAD_UNAVAILABLE}
              </p>
            </div>
          )}

          {isThreadView && !isGuest && threadInfo && threadInfo.canViewPrivate && (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${getKategoriStyle(
                    threadInfo.kategori
                  )}`}
                >
                  {getKategoriShortLabel(threadInfo.kategori)}
                </span>
                {threadInfo.semester && (
                  <span className="badge-indigo text-[10px] font-bold px-2 py-0.5 rounded-full tabular-nums">
                    SMT {threadInfo.semester}
                  </span>
                )}
                {threadInfo.matkul && threadInfo.matkul !== 'Umum' && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--surface-sub)] border border-[var(--border-widget)] text-[var(--text-secondary)]">
                    {threadInfo.matkul}
                  </span>
                )}
                {threadInfo.isPinned && (
                  <span className="badge-royal inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                    <Pin className="w-2.5 h-2.5" />
                    <span>Disematkan</span>
                  </span>
                )}
                {threadInfo.isSolved && (
                  <span className="badge-success inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                    <CheckCircle2 className="w-2.5 h-2.5" />
                    <span>Terjawab</span>
                  </span>
                )}
                {threadInfo.isMentionOnly && (
                  <span className="badge-indigo inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                    <Lock className="w-2.5 h-2.5" />
                    <span>Privat</span>
                  </span>
                )}
                {threadInfo.isLocked && (
                  <span className="badge-warning inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                    <Lock className="w-2.5 h-2.5" />
                    <span>Dikunci</span>
                  </span>
                )}
              </div>

              <div className="surface-sub rounded-xl p-3.5 flex items-center gap-2.5">
                {threadInfo.isAnonymous ? (
                  <span className="w-9 h-9 rounded-full bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-strong)] inline-flex items-center justify-center shrink-0">
                    <EyeOff className="w-4 h-4" />
                  </span>
                ) : (
                  <SafeAvatar
                    src={threadInfo.avatarUrl}
                    alt={threadInfo.authorName}
                    className="w-9 h-9 rounded-full object-cover border border-[var(--border-widget)] shrink-0 bg-[var(--surface-1)]"
                    fallback={
                      <span className="w-9 h-9 rounded-full bg-[#0F172A] text-[#38BDF8] border border-[#25468A] text-xs font-extrabold inline-flex items-center justify-center shrink-0">
                        {getInitials(threadInfo.authorName)}
                      </span>
                    }
                  />
                )}

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)] truncate">
                      {threadInfo.authorName}
                    </span>
                    {threadInfo.isModPost && (
                      <span className="badge-danger inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-1.5 py-0.2 rounded-full shrink-0">
                        <ShieldCheck className="w-2.5 h-2.5" />
                        <span>Mod</span>
                      </span>
                    )}
                  </div>
                  {threadInfo.createdAt && (
                    <span
                      title={formatFullTimestamp(threadInfo.createdAt)}
                      className="text-[11px] text-[var(--text-muted)]"
                    >
                      {formatTimeShort(threadInfo.createdAt)} •{' '}
                      {formatFullTimestamp(threadInfo.createdAt)}
                    </span>
                  )}
                </div>
              </div>

              <div className="space-y-2.5">
                <h4 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] leading-snug">
                  {threadInfo.judul}
                </h4>

                <div className="surface-sub rounded-xl p-4 text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-line break-words">
                  <InlineFormattedSnippet text={threadInfo.konten} />
                </div>
              </div>

              {threadInfo.attachments.length > 0 && (
                <div className="surface-sub rounded-xl p-3.5 space-y-2">
                  <div className="flex items-center gap-1.5 text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
                    <Paperclip className="w-3.5 h-3.5 text-[var(--accent-cyan)]" />
                    <span>{threadInfo.attachmentSummary || 'Lampiran'}</span>
                  </div>
                  <div className="space-y-1.5">
                    {threadInfo.attachments.map((att, idx) => (
                      <a
                        key={`${att.url}-${idx}`}
                        href={att.url}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[var(--surface-1)] border border-[var(--border-widget)] hover:border-[var(--accent-royal-border)] text-xs font-bold text-[var(--accent-royal)] transition-colors duration-150"
                      >
                        <span className="truncate">{att.label}</span>
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      </a>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center gap-3 text-xs font-bold text-[var(--text-secondary)] tabular-nums">
                <span className="badge-royal inline-flex items-center gap-1 px-2.5 py-1 rounded-full">
                  <ArrowBigUp className="w-3.5 h-3.5" />
                  <span>{threadInfo.upvoteCount} Dukungan</span>
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--surface-sub)] border border-[var(--border-widget)]">
                  <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>{threadInfo.replyCount} Komentar</span>
                </span>
              </div>
            </>
          )}
        </div>

        {/* Footer Sticky */}
        <div className="px-4 sm:px-5 py-3.5 border-t border-[var(--border-widget)] bg-[var(--surface-sub)] flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={handleClose}
            className="btn-ghost min-h-[40px] px-4 py-2 text-xs"
          >
            <span>Tutup</span>
          </button>

          {isPengumumanView && pengumumanInfo && (
            <button
              type="button"
              onClick={handleSharePengumuman}
              className={`${
                shareDone ? 'btn-success' : 'btn-primary tactile-btn'
              } min-h-[40px] px-4 py-2 text-xs`}
            >
              {shareDone ? (
                <Check className="w-3.5 h-3.5 btn-morph-check" />
              ) : (
                <Share2 className="w-3.5 h-3.5" />
              )}
              <span>{shareDone ? 'Tersalin' : 'Bagikan'}</span>
            </button>
          )}

          {!isPengumumanView &&
            !isKalenderView &&
            (!isThreadView || (!isGuest && threadInfo?.canViewPrivate)) &&
            typeof onOpenFull === 'function' && (
              <button
                type="button"
                onClick={handleOpenFullClick}
                className="btn-primary tactile-btn min-h-[40px] px-4 py-2 text-xs"
              >
                <span>Buka Detail Penuh</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
        </div>
      </aside>
    </div>,
    document.body
  );
}