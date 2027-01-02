import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';
import {
  PORTAL_IDENTITY,
  applyUiPreferencesToDocument,
  readUiPreferences,
} from './utils/portalUtils';

const CSS_RELOAD_FLAG = 'sifp013_css_reload_v2';
const SW_RELOAD_FLAG = 'sifp013_sw_reload_v1';
const STYLESHEET_WAIT_TIMEOUT_MS = 1200;

function stripRecoveryQueryParam() {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('_r')) {
      url.searchParams.delete('_r');
      const cleanPath = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(window.history.state ?? null, '', cleanPath);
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

function isPortalServiceWorker(registration) {
  const scriptUrl =
    registration?.active?.scriptURL ||
    registration?.waiting?.scriptURL ||
    registration?.installing?.scriptURL ||
    '';
  if (!scriptUrl) return false;
  try {
    const parsed = new URL(scriptUrl);
    return parsed.origin === window.location.origin && parsed.pathname === '/sw.js';
  } catch {
    return false;
  }
}

function emitSwUpdateAvailable(registration) {
  if (typeof window === 'undefined' || !registration?.waiting) return;
  window.dispatchEvent(
    new CustomEvent('sifp013-sw-update', {
      detail: {
        hasUpdate: true,
        applyUpdate: () => window.__SIFP013_SW__?.applyUpdate?.(),
      },
    })
  );
}

async function registerPortalServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

  let activeRegistration = null;
  let userRequestedUpdate = false;
  let reloadingForSw = false;

  const clearUserCaches = async () => {
    try {
      const controller = navigator.serviceWorker.controller || activeRegistration?.active;
      if (controller && typeof controller.postMessage === 'function') {
        await new Promise((resolve) => {
          let settled = false;
          const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
          let timer = null;

          const finish = () => {
            if (settled) return;
            settled = true;
            if (timer !== null) window.clearTimeout(timer);
            try {
              channel?.port1?.close();
            } catch {
              // Abaikan error penutupan port
            }
            resolve();
          };

          timer = window.setTimeout(finish, 800);

          if (channel) {
            channel.port1.onmessage = finish;
            controller.postMessage({ type: 'CLEAR_USER_CACHES' }, [channel.port2]);
          } else {
            controller.postMessage({ type: 'CLEAR_USER_CACHES' });
            finish();
          }
        });
      }
    } catch {
      // Abaikan jika kanal pesan SW tidak tersedia
    }
  };

  const applyUpdate = () => {
    const waiting = activeRegistration?.waiting;
    if (!waiting) return false;
    userRequestedUpdate = true;
    try {
      window.sessionStorage.removeItem(SW_RELOAD_FLAG);
    } catch {
      // Abaikan jika sessionStorage dibatasi
    }
    try {
      waiting.postMessage({ type: 'SKIP_WAITING' });
      return true;
    } catch {
      return false;
    }
  };

  window.__SIFP013_SW__ = {
    applyUpdate,
    clearUserCaches,
    hasUpdate: () => Boolean(activeRegistration?.waiting),
  };

  // Di mode development, bersihkan SW lama agar HMR Vite tetap mulus
  if (!import.meta.env.PROD) {
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.unregister().catch(() => false)));
    } catch {
      // Abaikan
    }
    return;
  }

  try {
    // Hapus hanya SW asing/legacy yang bukan /sw.js
    const existingRegs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      existingRegs
        .filter((reg) => !isPortalServiceWorker(reg))
        .map((reg) => reg.unregister().catch(() => false))
    );

    const registration = await navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });
    activeRegistration = registration;

    if (registration.waiting && navigator.serviceWorker.controller) {
      emitSwUpdateAvailable(registration);
    }

    registration.addEventListener('updatefound', () => {
      const nextWorker = registration.installing;
      if (!nextWorker) return;
      nextWorker.addEventListener('statechange', () => {
        if (nextWorker.state === 'installed' && navigator.serviceWorker.controller) {
          emitSwUpdateAvailable(registration);
        }
      });
    });

    // Cegah infinite reload loop: reload sekali saja saat user menyetujui "Muat Ulang"
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!userRequestedUpdate || reloadingForSw) return;
      reloadingForSw = true;
      triggerSingleCacheBustedReload(SW_RELOAD_FLAG);
    });
  } catch {
    // Abaikan jika browser/WebView membatasi registrasi Service Worker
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
    'min-h-[100dvh] flex items-center justify-center bg-[var(--canvas-bg)] text-[var(--canvas-text)] p-4';

  const card = document.createElement('div');
  card.className =
    'surface-overlay w-full max-w-sm rounded-2xl p-6 text-center space-y-3';

  const title = document.createElement('h1');
  title.className = 'text-base font-extrabold text-[var(--text-primary)]';
  title.textContent = 'Akses Frame Diblokir';

  const desc = document.createElement('p');
  desc.className = 'text-xs text-[var(--text-secondary)] leading-relaxed';
  desc.textContent = `Demi keamanan sesi, buka Portal ${PORTAL_IDENTITY.classCode} langsung di tab baru.`;

  const link = document.createElement('a');
  link.href = window.location.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.className = 'btn-primary tactile-btn min-h-[42px] px-4 py-2 text-xs';
  link.textContent = 'Buka di Tab Baru';

  card.append(title, desc, link);
  wrapper.appendChild(card);
  container.replaceChildren(wrapper);
}

stripRecoveryQueryParam();
applyUiPreferencesToDocument(readUiPreferences());
installStylesheetRecoveryGuard();
void registerPortalServiceWorker();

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