/* Inisialisasi tema awal sebelum render pertama (anti-FOUC, CSP script-src 'self') */
(function initPortalTheme() {
  try {
    var saved = window.localStorage.getItem('portal_theme_v1');
    var prefersDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var theme = saved === 'dark' || saved === 'light' ? saved : prefersDark ? 'dark' : 'light';
    var isDark = theme === 'dark';
    var bgHex = isDark ? '#050914' : '#E8F0FA';
    var root = document.documentElement;

    root.classList.add('portal-preload');
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
    root.style.backgroundColor = bgHex;

    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i += 1) {
      if (!metas[i].hasAttribute('media')) {
        metas[i].setAttribute('content', bgHex);
      }
    }

    // Pengaman: pastikan kelas preload selalu dilepas meski bundle gagal dimuat
    window.setTimeout(function releasePreloadFallback() {
      root.classList.remove('portal-preload');
    }, 600);
  } catch (_err) {
    // Abaikan jika browser membatasi akses storage
  }
})();