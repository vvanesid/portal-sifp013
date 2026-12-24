import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Info,
  X,
  GripHorizontal,
  RotateCcw,
} from 'lucide-react';
import { createThrottledFn, sanitizePlainText, triggerHaptic } from '../utils/portalUtils';

const TOAST_POS_STORAGE_KEY = 'sifp013_alert_toast_pos_v1';
const DEFAULT_DURATION_MS = 2500;
const ACTION_DURATION_MS = 4000;
const ERROR_DURATION_MS = 3200;
const HOLD_CLEAR_ALL_MS = 420;
const MAX_VISIBLE_TOASTS = 4;
const MAX_FRAME_DELTA_MS = 100;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function getViewportBounds() {
  if (typeof window === 'undefined') return { width: 1280, height: 800 };
  return {
    width: document.documentElement?.clientWidth || window.innerWidth,
    height: document.documentElement?.clientHeight || window.innerHeight,
  };
}

function getToastBoxWidth(viewportWidth) {
  return Math.min(368, Math.max(276, viewportWidth - 28));
}

function getDefaultToastPos(viewport) {
  const { width } = viewport || getViewportBounds();
  const boxW = getToastBoxWidth(width);
  if (width < 768) {
    return {
      x: Math.max(14, Math.round((width - boxW) / 2)),
      y: 72,
    };
  }
  return {
    x: Math.max(16, width - boxW - 20),
    y: 76,
  };
}

function clampToastPos(x, y, estimatedHeight = 96, viewport = null) {
  const { width, height } = viewport || getViewportBounds();
  const boxW = getToastBoxWidth(width);
  const isMobile = width < 768;
  const minX = 12;
  const maxX = Math.max(minX, width - boxW - 12);
  const minY = 12;
  const maxY = Math.max(minY, height - estimatedHeight - (isMobile ? 96 : 16));

  return {
    x: Math.min(Math.max(minX, Math.round(x)), maxX),
    y: Math.min(Math.max(minY, Math.round(y)), maxY),
  };
}

function readSavedToastPos(viewport) {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const rawStr = sessionStorage.getItem(TOAST_POS_STORAGE_KEY);
    if (!rawStr) return null;
    const raw = JSON.parse(rawStr, (key, value) =>
      FORBIDDEN_JSON_KEYS.has(key) ? undefined : value
    );
    if (
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      Number.isFinite(raw.x) &&
      Number.isFinite(raw.y)
    ) {
      return clampToastPos(raw.x, raw.y, 96, viewport);
    }
  } catch {
    // Abaikan jika sessionStorage tidak tersedia atau korup
  }
  return null;
}

function getToastTheme(type) {
  const normalized = String(type || 'info').toLowerCase();
  if (normalized === 'sukses' || normalized === 'success') {
    return {
      title: 'Berhasil',
      accentBar: 'bg-gradient-to-r from-[#059669] to-[#34D399]',
      borderCls: 'border-[var(--status-success-border)]',
      iconWrap: 'badge-success',
      titleColor: 'text-[var(--status-success-text)]',
      Icon: CheckCircle2,
    };
  }
  if (normalized === 'error' || normalized === 'danger') {
    return {
      title: 'Gagal',
      accentBar: 'bg-gradient-to-r from-[#E11D48] to-[#FB7185]',
      borderCls: 'border-[var(--status-danger-border)]',
      iconWrap: 'badge-danger',
      titleColor: 'text-[var(--status-danger-text)]',
      Icon: AlertCircle,
    };
  }
  if (normalized === 'warning' || normalized === 'peringatan') {
    return {
      title: 'Perhatian',
      accentBar: 'bg-gradient-to-r from-[#D97706] to-[#FBBF24]',
      borderCls: 'border-[var(--status-warning-border)]',
      iconWrap: 'badge-warning',
      titleColor: 'text-[var(--status-warning-text)]',
      Icon: AlertTriangle,
    };
  }
  return {
    title: 'Info',
    accentBar: 'bg-gradient-to-r from-[#2563EB] via-[#3B82F6] to-[#38BDF8]',
    borderCls: 'border-[var(--accent-royal-border)]',
    iconWrap: 'badge-royal',
    titleColor: 'text-[var(--accent-royal)]',
    Icon: Info,
  };
}

const SingleToastCard = memo(function SingleToastCard({
  toast,
  totalCount,
  isInteracting,
  hasCustomPos,
  onStartDockDrag,
  onResetPos,
  onDismiss,
  onDismissAll,
}) {
  const theme = useMemo(() => getToastTheme(toast.type), [toast.type]);
  const IconComp = theme.Icon;

  const safeTitle = useMemo(
    () => sanitizePlainText(toast.title || theme.title, { maxLen: 60 }) || theme.title,
    [toast.title, theme.title]
  );
  const safeMessage = useMemo(
    () => sanitizePlainText(toast.message || '', { maxLen: 240 }),
    [toast.message]
  );
  const safeAction = useMemo(() => {
    if (
      toast.action &&
      typeof toast.action === 'object' &&
      typeof toast.action.onClick === 'function'
    ) {
      return {
        label: sanitizePlainText(toast.action.label || 'Urungkan', { maxLen: 24 }) || 'Urungkan',
        onClick: toast.action.onClick,
      };
    }
    return null;
  }, [toast.action]);

  const isErrorType = ['error', 'danger'].includes(String(toast.type || '').toLowerCase());
  const fallbackDuration = safeAction
    ? ACTION_DURATION_MS
    : isErrorType
    ? ERROR_DURATION_MS
    : DEFAULT_DURATION_MS;
  const totalDuration = Math.max(1200, Number(toast.duration) || fallbackDuration);

  const [hovered, setHovered] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [exitDirection, setExitDirection] = useState('up');
  const [holdingClose, setHoldingClose] = useState(false);

  const progressBarRef = useRef(null);
  const remainingRef = useRef(totalDuration);
  const lastTickRef = useRef(0);
  const exitingRef = useRef(false);
  const actionTriggeredRef = useRef(false);
  const holdTimerRef = useRef(null);
  const holdTriggeredRef = useRef(false);
  const dismissTimerRef = useRef(null);

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const triggerDismiss = useCallback(
    (dir = 'up') => {
      if (exitingRef.current) return;
      exitingRef.current = true;
      clearHoldTimer();
      setExitDirection(dir);
      setExiting(true);
      dismissTimerRef.current = window.setTimeout(() => {
        onDismiss?.(toast.id);
      }, 150);
    },
    [clearHoldTimer, onDismiss, toast.id]
  );

  const triggerDismissAll = useCallback(() => {
    if (exitingRef.current) return;
    exitingRef.current = true;
    clearHoldTimer();
    setExitDirection('up');
    setExiting(true);
    dismissTimerRef.current = window.setTimeout(() => {
      if (typeof onDismissAll === 'function') {
        onDismissAll();
      } else {
        onDismiss?.(toast.id);
      }
    }, 150);
  }, [clearHoldTimer, onDismiss, onDismissAll, toast.id]);

  const handleTriggerAction = useCallback(
    (e) => {
      e.stopPropagation();
      if (!safeAction || actionTriggeredRef.current) return;
      actionTriggeredRef.current = true;
      triggerHaptic(8);
      try {
        safeAction.onClick();
      } finally {
        triggerDismiss('up');
      }
    },
    [safeAction, triggerDismiss]
  );

  // Countdown presisi berbasis rAF; berhenti total saat tab tersembunyi (0 CPU idle)
  useEffect(() => {
    const paused = hovered || isInteracting || holdingClose || exiting;
    if (paused) return undefined;

    let rafId = null;

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const step = (now) => {
      rafId = null;
      if (document.hidden) return;

      const rawDt = Math.max(0, now - lastTickRef.current);
      const dt = Math.min(rawDt, MAX_FRAME_DELTA_MS);
      lastTickRef.current = now;
      remainingRef.current = Math.max(0, remainingRef.current - dt);

      if (progressBarRef.current) {
        const ratio = remainingRef.current / totalDuration;
        progressBarRef.current.style.transform = `scaleX(${ratio})`;
      }

      if (remainingRef.current <= 0) {
        triggerDismiss('up');
        return;
      }
      rafId = window.requestAnimationFrame(step);
    };

    const startLoop = () => {
      if (document.hidden || rafId !== null) return;
      lastTickRef.current = performance.now();
      rafId = window.requestAnimationFrame(step);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startLoop();
      }
    };

    startLoop();
    document.addEventListener('visibilitychange', handleVisibilityChange, { passive: true });
    return () => {
      stopLoop();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [hovered, isInteracting, holdingClose, exiting, totalDuration, triggerDismiss]);

  useEffect(() => {
    return () => {
      clearHoldTimer();
      if (dismissTimerRef.current) window.clearTimeout(dismissTimerRef.current);
    };
  }, [clearHoldTimer]);

  // Handler Tombol X: sekali klik tutup; tahan ~420ms tutup semua
  const handleClosePointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    holdTriggeredRef.current = false;
    setHoldingClose(true);
    clearHoldTimer();

    if (totalCount > 1) {
      holdTimerRef.current = window.setTimeout(() => {
        holdTriggeredRef.current = true;
        setHoldingClose(false);
        triggerHaptic(10);
        triggerDismissAll();
      }, HOLD_CLEAR_ALL_MS);
    }
  };

  const handleClosePointerUp = (e) => {
    e.stopPropagation();
    clearHoldTimer();
    const wasHolding = holdingClose;
    setHoldingClose(false);
    if (wasHolding && !holdTriggeredRef.current) {
      triggerDismiss('up');
    }
  };

  const handleClosePointerCancel = (e) => {
    e.stopPropagation();
    clearHoldTimer();
    setHoldingClose(false);
  };

  const exitTransformClass = exiting
    ? exitDirection === 'left'
      ? 'opacity-0 -translate-x-12 scale-95'
      : exitDirection === 'right'
      ? 'opacity-0 translate-x-12 scale-95'
      : 'opacity-0 -translate-y-2.5 scale-95'
    : 'opacity-100 translate-x-0 translate-y-0 scale-100';

  return (
    <div
      role={isErrorType ? 'alert' : 'status'}
      aria-live={isErrorType ? 'assertive' : 'polite'}
      aria-atomic="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={(e) =>
        onStartDockDrag(e, (swipeDir) => triggerDismiss(swipeDir || 'right'))
      }
      style={{ touchAction: 'none' }}
      className={`surface-overlay relative overflow-hidden rounded-2xl ${theme.borderCls} transition-[opacity,transform] duration-150 ease-out cursor-grab active:cursor-grabbing ${exitTransformClass}`}
    >
      <div className="px-3.5 py-3 flex items-start gap-2.5">
        <div
          className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${theme.iconWrap}`}
        >
          <IconComp className="w-4 h-4" />
        </div>

        <div className="min-w-0 flex-1 pr-1">
          <div className="flex items-center gap-1.5">
            <span
              className={`text-[11px] font-extrabold uppercase tracking-wide ${theme.titleColor}`}
            >
              {safeTitle}
            </span>
            <GripHorizontal className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          </div>
          <p className="text-xs sm:text-[13px] font-semibold text-[var(--text-primary)] leading-snug mt-0.5 break-words">
            {safeMessage}
          </p>

          {safeAction && (
            <div className="mt-2">
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={handleTriggerAction}
                className="badge-royal hover:bg-[var(--accent-royal)] hover:text-white active:scale-95 min-h-[40px] sm:min-h-[36px] px-3 py-1.5 rounded-lg text-[11px] font-extrabold inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)]"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{safeAction.label}</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0 -mr-1 -mt-0.5">
          {hasCustomPos && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onResetPos();
              }}
              title="Reset posisi"
              aria-label="Reset posisi notifikasi"
              className="w-10 h-10 sm:w-9 sm:h-9 rounded-full bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border border-[var(--border-widget)] text-[var(--text-muted)] hover:text-[var(--accent-royal)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onPointerDown={handleClosePointerDown}
            onPointerUp={handleClosePointerUp}
            onPointerCancel={handleClosePointerCancel}
            onPointerLeave={handleClosePointerCancel}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                triggerDismiss('up');
              }
            }}
            title={totalCount > 1 ? 'Tutup (tahan: tutup semua)' : 'Tutup'}
            aria-label="Tutup notifikasi"
            className={`relative w-10 h-10 rounded-full border flex items-center justify-center transition-colors duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-royal)] ${
              holdingClose
                ? 'bg-[var(--accent-royal)] text-white border-[var(--accent-royal)] scale-95'
                : 'bg-[var(--surface-sub)] hover:bg-[var(--bg-muted)] border-[var(--border-widget)] active:scale-95 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <X className="w-4 h-4 stroke-[2.5]" />
          </button>
        </div>
      </div>

      {/* Progress Bar Countdown */}
      <div className="h-[3px] w-full bg-[var(--border-solid)] overflow-hidden">
        <div
          ref={progressBarRef}
          style={{ transformOrigin: 'left center', transform: 'scaleX(1)' }}
          className={`h-full w-full ${theme.accentBar} will-change-transform`}
        />
      </div>
    </div>
  );
});

export default function AlertToast({ toasts = [], onDismiss, onDismissAll }) {
  const [viewport, setViewport] = useState(() => getViewportBounds());
  const [savedPos, setSavedPos] = useState(() => readSavedToastPos(getViewportBounds()));
  const [isDragging, setIsDragging] = useState(false);

  const visibleToasts = useMemo(
    () => (Array.isArray(toasts) ? toasts.slice(-MAX_VISIBLE_TOASTS) : []),
    [toasts]
  );

  const dockRef = useRef(null);
  const dragStateRef = useRef({
    active: false,
    moved: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    lastDx: 0,
    lastDy: 0,
    onSwipeDismiss: null,
  });

  useEffect(() => {
    const syncViewport = createThrottledFn(() => {
      const nextViewport = getViewportBounds();
      setViewport(nextViewport);
      setSavedPos((prev) => (prev ? clampToastPos(prev.x, prev.y, 96, nextViewport) : null));
    }, 120);

    window.addEventListener('resize', syncViewport, { passive: true });
    window.addEventListener('orientationchange', syncViewport, { passive: true });
    return () => {
      syncViewport.cancel();
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', syncViewport);
    };
  }, []);

  const resolvedPos = useMemo(() => {
    const heightEst = Math.max(88, visibleToasts.length * 76);
    if (savedPos) return clampToastPos(savedPos.x, savedPos.y, heightEst, viewport);
    const defaultPos = getDefaultToastPos(viewport);
    return clampToastPos(defaultPos.x, defaultPos.y, heightEst, viewport);
  }, [savedPos, viewport, visibleToasts.length]);

  const boxWidth = useMemo(() => getToastBoxWidth(viewport.width), [viewport.width]);

  const handleStartDockDrag = useCallback(
    (e, onSwipeDismiss) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (!dockRef.current) return;

      try {
        dockRef.current.setPointerCapture?.(e.pointerId);
      } catch {
        // Abaikan jika browser menolak pointer capture
      }

      dragStateRef.current = {
        active: true,
        moved: false,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originX: resolvedPos.x,
        originY: resolvedPos.y,
        lastDx: 0,
        lastDy: 0,
        onSwipeDismiss,
      };
    },
    [resolvedPos.x, resolvedPos.y]
  );

  const handleDockPointerMove = (e) => {
    const st = dragStateRef.current;
    if (!st.active) return;

    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    st.lastDx = dx;
    st.lastDy = dy;

    if (!st.moved && Math.hypot(dx, dy) > 5) {
      st.moved = true;
      setIsDragging(true);
    }

    if (st.moved && dockRef.current) {
      dockRef.current.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }
  };

  const handleDockPointerEnd = (e) => {
    const st = dragStateRef.current;
    if (!st.active) return;

    try {
      if (dockRef.current?.hasPointerCapture?.(e.pointerId)) {
        dockRef.current.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Abaikan jika pointer sudah dilepas
    }

    const { moved, originX, originY, lastDx, lastDy, onSwipeDismiss } = st;
    st.active = false;
    st.moved = false;
    setIsDragging(false);

    if (dockRef.current) {
      dockRef.current.style.transform = 'translate3d(0px, 0px, 0px)';
    }

    if (!moved) return;

    // Swipe horizontal cepat (>135px dengan gerakan vertikal minimal) -> tutup notifikasi
    if (Math.abs(lastDx) > 135 && Math.abs(lastDy) < 55 && typeof onSwipeDismiss === 'function') {
      triggerHaptic(8);
      onSwipeDismiss(lastDx < 0 ? 'left' : 'right');
      return;
    }

    const heightEst = dockRef.current?.offsetHeight || Math.max(88, visibleToasts.length * 76);
    const nextClamped = clampToastPos(originX + lastDx, originY + lastDy, heightEst, viewport);
    setSavedPos(nextClamped);
    try {
      sessionStorage.setItem(TOAST_POS_STORAGE_KEY, JSON.stringify(nextClamped));
    } catch {
      // Abaikan jika sessionStorage penuh
    }
  };

  const handleResetPos = useCallback(() => {
    setSavedPos(null);
    try {
      sessionStorage.removeItem(TOAST_POS_STORAGE_KEY);
    } catch {
      // Abaikan
    }
  }, []);

  if (typeof document === 'undefined' || visibleToasts.length === 0) {
    return null;
  }

  return createPortal(
    <div
      ref={dockRef}
      onPointerMove={handleDockPointerMove}
      onPointerUp={handleDockPointerEnd}
      onPointerCancel={handleDockPointerEnd}
      style={{
        left: `${resolvedPos.x}px`,
        top: `${resolvedPos.y}px`,
        marginTop: 'env(safe-area-inset-top, 0px)',
        width: `${boxWidth}px`,
      }}
      className={`portal-floating-layer fixed z-[80] flex flex-col gap-2.5 select-none will-change-transform ${
        isDragging ? '' : 'transition-[left,top] duration-150 ease-out'
      }`}
    >
      {visibleToasts.map((toast, idx) => (
        <SingleToastCard
          key={toast.id}
          toast={toast}
          totalCount={visibleToasts.length}
          isInteracting={isDragging}
          hasCustomPos={Boolean(savedPos) && idx === 0}
          onStartDockDrag={handleStartDockDrag}
          onResetPos={handleResetPos}
          onDismiss={onDismiss}
          onDismissAll={onDismissAll}
        />
      ))}
    </div>,
    document.body
  );
}