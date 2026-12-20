import { memo, useEffect, useRef } from 'react';

const AmbientBackground = memo(function AmbientBackground() {
  const rootRef = useRef(null);

  // Jeda animasi latar otomatis saat tab tidak aktif (hemat baterai & GPU)
  useEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl || typeof document === 'undefined') return undefined;

    const syncVisibility = () => {
      rootEl.classList.toggle('ambient-paused', Boolean(document.hidden));
    };

    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      rootEl.classList.remove('ambient-paused');
    };
  }, []);

  // Desktop-only Wide Cursor Ambient Glow (0 re-render via CSS custom properties + rAF)
  useEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl || typeof window === 'undefined') return undefined;

    const finePointerQuery = window.matchMedia?.('(hover: hover) and (pointer: fine)');
    const reducedMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');

    if (!finePointerQuery?.matches || reducedMotionQuery?.matches) {
      return undefined;
    }

    let rafId = null;
    let nextX = 0;
    let nextY = 0;
    let isVisible = false;

    const flushCursor = () => {
      rafId = null;
      rootEl.style.setProperty('--cursor-x', `${Math.round(nextX)}px`);
      rootEl.style.setProperty('--cursor-y', `${Math.round(nextY)}px`);
      if (!isVisible) {
        isVisible = true;
        rootEl.style.setProperty('--cursor-opacity', '1');
      }
    };

    const handlePointerMove = (e) => {
      if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      nextX = e.clientX;
      nextY = e.clientY;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flushCursor);
      }
    };

    const handlePointerLeave = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (isVisible) {
        isVisible = false;
        rootEl.style.setProperty('--cursor-opacity', '0');
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    document.addEventListener('pointerleave', handlePointerLeave, { passive: true });
    window.addEventListener('blur', handlePointerLeave);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerleave', handlePointerLeave);
      window.removeEventListener('blur', handlePointerLeave);
      rootEl.style.removeProperty('--cursor-x');
      rootEl.style.removeProperty('--cursor-y');
      rootEl.style.removeProperty('--cursor-opacity');
    };
  }, []);

  return (
    <div ref={rootRef} aria-hidden="true" className="ambient-bg-root">
      {/* Lapisan 1: Drifting Ambient Aurora (3 bola radial-gradient lembut, siklus 17s / 21s / 25s) */}
      <div className="ambient-aurora-layer">
        <div className="ambient-orb ambient-orb-cyan" />
        <div className="ambient-orb ambient-orb-cobalt" />
        <div className="ambient-orb ambient-orb-indigo" />
      </div>

      {/* Lapisan 2: Full-Canvas Dot-Grid 36px dengan Radial Mask */}
      <div className="ambient-dot-grid" />

      {/* Lapisan 3: Diagonal Blue Light Sweep (siklus 13.5s, transform & opacity only) */}
      <div className="ambient-light-sweep" />

      {/* Lapisan 4: Desktop-Only Data-Wave Lines (kontur vektor SVG ultra-tipis) */}
      <div className="ambient-data-waves">
        <div className="ambient-wave-track">
          {[0, 1].map((tileIdx) => (
            <svg
              key={tileIdx}
              viewBox="0 0 1440 360"
              preserveAspectRatio="none"
              className="ambient-wave-svg"
            >
              <path
                d="M0 150 C240 90 480 210 720 150 C960 90 1200 210 1440 150"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
              />
              <path
                d="M0 205 C260 255 500 135 720 195 C940 255 1180 145 1440 205"
                fill="none"
                stroke="currentColor"
                strokeWidth="1"
              />
              <path
                d="M0 260 C280 210 520 305 720 255 C920 205 1160 300 1440 260"
                fill="none"
                stroke="currentColor"
                strokeWidth="0.9"
              />
            </svg>
          ))}
        </div>
      </div>

      {/* Lapisan 5: Desktop-Only Wide Cursor Ambient Glow */}
      <div className="ambient-cursor-glow" />

      {/* Lapisan 6: Grain Statis Halus (anti color-banding) */}
      <div className="ambient-grain" />
    </div>
  );
});

export default AmbientBackground;