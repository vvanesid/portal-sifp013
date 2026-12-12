import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';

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

const rootElement = document.getElementById('root');

if (rootElement) {
  if (isEmbeddedInCrossOriginFrame()) {
    renderFrameBlockedNotice(rootElement);
  } else {
    createRoot(rootElement).render(
      <StrictMode>
        <App />
      </StrictMode>
    );
  }
}