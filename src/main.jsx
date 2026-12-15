import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';

const SW_CLEANUP_FLAG = 'sifp013_sw_cleaned_v1';
const CSS_RELOAD_FLAG = 'sifp013_css_reload_v2';
const STYLESHEET_WAIT_TIMEOUT_MS = 1200;

function stripRecoveryQueryParam() {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('_r')) {
      url.searchParams.delete('_r');
      const cleanPath = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(null, '', cleanPath);
    }
  } catch {
    // Abaikan jika browser membatasi history API
  }
}

function triggerSingleCacheBustedReload(flagKey) {
  if (typeof window === 'undefined') return;
  try {
    if (window.sessionStorage.getItem(flagKey) === '1') return;
    window.sessionStorage.setItem(flagKey, '1');
  } catch {
    return;
  }

  try {
    const url = new URL(window.location.href);
    url.searchParams.set('_r', String(Date.now()));
    window.location.replace(url.toString());
  } catch {
    window.location.reload();
  }
}

async function cleanupLegacyServiceWorkers() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    if (!Array.isArray(registrations) || registrations.length === 0) return;

    await Promise.all(registrations.map((reg) => reg.unregister().catch(() => false)));

    if ('caches' in window) {
      const cacheNames = await window.caches.keys();
      await Promise.all(cacheNames.map((name) => window.caches.delete(name).catch(() => false)));
    }

    triggerSingleCacheBustedReload(SW_CLEANUP_FLAG);
  } catch {
    // Abaikan jika browser membatasi akses Service Worker / Cache API
  }
}

function isLocalAssetStylesheet(el) {
  if (!el || el.tagName !== 'LINK' || el.getAttribute('rel') !== 'stylesheet') {
    return false;
  }
  const href = String(el.getAttribute('href') || '');
  return href.startsWith('/assets/') || href.startsWith(`${window.location.origin}/assets/`);
}

function isStylesheetBroken(link) {
  if (!link || !link.sheet) return true;
  try {
    return link.sheet.cssRules.length === 0;
  } catch {
    return false;
  }
}

function retryBrokenStylesheet(link) {
  if (!link || !document.head || link.dataset.cssRetried === '1') return null;
  link.dataset.cssRetried = '1';

  try {
    const parsed = new URL(link.href, window.location.origin);
    if (parsed.origin !== window.location.origin || !parsed.pathname.startsWith('/assets/')) {
      return null;
    }
    parsed.searchParams.set('v', String(Date.now()));

    const freshLink = document.createElement('link');
    freshLink.rel = 'stylesheet';
    freshLink.href = parsed.toString();
    if (link.hasAttribute('crossorigin')) {
      freshLink.crossOrigin = link.getAttribute('crossorigin') || '';
    }
    freshLink.dataset.cssRetried = '1';
    freshLink.addEventListener('error', () => {
      triggerSingleCacheBustedReload(CSS_RELOAD_FLAG);
    });

    document.head.appendChild(freshLink);
    return freshLink;
  } catch {
    triggerSingleCacheBustedReload(CSS_RELOAD_FLAG);
    return null;
  }
}

function installStylesheetRecoveryGuard() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const inspectAllStylesheets = () => {
    try {
      const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));
      links.forEach((link) => {
        if (isLocalAssetStylesheet(link) && isStylesheetBroken(link)) {
          retryBrokenStylesheet(link);
        }
      });
    } catch {
      // Abaikan jika akses stylesheet dibatasi browser
    }
  };

  window.addEventListener(
    'error',
    (event) => {
      if (isLocalAssetStylesheet(event?.target)) {
        retryBrokenStylesheet(event.target);
      }
    },
    true
  );

  if (document.readyState === 'complete') {
    inspectAllStylesheets();
  } else {
    window.addEventListener('load', inspectAllStylesheets, { once: true });
  }
}

// Tunggu stylesheet lokal siap sebelum mount React (mencegah FOUC pada refresh)
function waitForStylesheetsReady(timeoutMs = STYLESHEET_WAIT_TIMEOUT_MS) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve();
  }

  const localLinks = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).filter(
    isLocalAssetStylesheet
  );

  if (localLinks.length === 0) {
    return Promise.resolve();
  }

  const pendingPromises = [];

  for (const link of localLinks) {
    if (!isStylesheetBroken(link)) continue;

    // Jika dokumen sudah selesai tapi stylesheet tetap kosong, segera retry
    const targetLink =
      document.readyState === 'complete' ? retryBrokenStylesheet(link) || link : link;

    pendingPromises.push(
      new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        targetLink.addEventListener('load', done, { once: true });
        targetLink.addEventListener('error', done, { once: true });
        if (!isStylesheetBroken(targetLink)) done();
      })
    );
  }

  if (pendingPromises.length === 0) {
    return Promise.resolve();
  }

  return Promise.race([
    Promise.all(pendingPromises),
    new Promise((resolve) => window.setTimeout(resolve, timeoutMs)),
  ]);
}

function releasePreloadTransitionLock() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const root = document.documentElement;
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      root.classList.remove('portal-preload');
      root.style.backgroundColor = '';
    });
  });
}

function isEmbeddedInCrossOriginFrame() {
  if (typeof window === 'undefined' || window.top === window.self) {
    return false;
  }

  try {
    window.top.location.replace(window.self.location.href);
    return true;
  } catch {
    return true;
  }
}

function renderFrameBlockedNotice(container) {
  const wrapper = document.createElement('div');
  wrapper.className =
    'min-h-screen flex items-center justify-center bg-[#F3F7FC] text-[#0B1324] p-4';

  const card = document.createElement('div');
  card.className =
    'w-full max-w-sm rounded-2xl bg-[#0A1326] text-white border border-[#38BDF8]/40 p-6 text-center space-y-3 shadow-xl';

  const title = document.createElement('h1');
  title.className = 'text-base font-extrabold text-[#7DD3FC]';
  title.textContent = 'Akses Frame Diblokir';

  const desc = document.createElement('p');
  desc.className = 'text-xs text-[#B8CCE0] leading-relaxed';
  desc.textContent = 'Demi keamanan sesi, buka Portal SIFP013 langsung di tab baru.';

  const link = document.createElement('a');
  link.href = window.location.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.className =
    'inline-flex items-center justify-center px-4 py-2 rounded-xl bg-[#38BDF8] text-[#060A14] text-xs font-extrabold hover:bg-[#7DD3FC] transition';
  link.textContent = 'Buka di Tab Baru';

  card.append(title, desc, link);
  wrapper.appendChild(card);
  container.replaceChildren(wrapper);
}

stripRecoveryQueryParam();
installStylesheetRecoveryGuard();
void cleanupLegacyServiceWorkers();

const rootElement = document.getElementById('root');

if (rootElement) {
  if (isEmbeddedInCrossOriginFrame()) {
    renderFrameBlockedNotice(rootElement);
    releasePreloadTransitionLock();
  } else {
    void waitForStylesheetsReady().then(() => {
      createRoot(rootElement).render(
        <StrictMode>
          <App />
        </StrictMode>
      );
      releasePreloadTransitionLock();
    });
  }
}