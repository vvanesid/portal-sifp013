/* Inisialisasi tema awal sebelum render pertama (anti-FOUC, CSP script-src 'self') */
(function initPortalTheme() {
  try {
    var saved = window.localStorage.getItem('portal_theme_v1');
    var prefersDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var theme = saved === 'dark' || saved === 'light' ? saved : prefersDark ? 'dark' : 'light';
    var root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
  } catch {
    // Abaikan jika browser membatasi akses storage
  }
})();