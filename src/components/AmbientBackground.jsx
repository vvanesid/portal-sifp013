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
    document.addEventListener('visibilitychange', syncVisibility, { passive: true });
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      rootEl.classList.remove('ambient-paused');
    };
  }, []);

  return (
    <div ref={rootRef} aria-hidden="true" className="ambient-bg-root">
      {/* Lapisan 1: Drifting Ambient Aurora (2 orb radial-gradient GPU, transform only) */}
      <div className="ambient-aurora-layer">
        <div className="ambient-orb ambient-orb-cyan" />
        <div className="ambient-orb ambient-orb-cobalt" />
      </div>

      {/* Lapisan 2: Full-Canvas Dot-Grid 36px dengan Radial Mask */}
      <div className="ambient-dot-grid" />

      {/* Lapisan 3: Grain Statis Halus (anti color-banding) */}
      <div className="ambient-grain" />
    </div>
  );
});

export default AmbientBackground;