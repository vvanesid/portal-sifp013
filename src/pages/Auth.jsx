import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import Login from './Login';
import {
  buildSafeRoutePath,
  isSupabaseAuthCallbackHash,
  sanitizePlainText,
  scrubAuthCallbackHash,
} from '../utils/portalUtils';

function hasAuthCallbackQueryParams(rawSearch = '') {
  if (!rawSearch) return false;
  try {
    const params = new URLSearchParams(rawSearch);
    return (
      params.has('error') ||
      params.has('error_code') ||
      params.has('error_description') ||
      params.has('type')
    );
  } catch {
    return false;
  }
}

function parseSafeCallbackNotice() {
  if (typeof window === 'undefined') return null;

  const rawHash = String(window.location.hash || '');
  const rawSearch = String(window.location.search || '');

  if (!rawHash && !rawSearch) return null;

  try {
    const hashParams = new URLSearchParams(rawHash.replace(/^#\/?/, ''));
    const searchParams = new URLSearchParams(rawSearch);

    const errCode = (
      hashParams.get('error_code') ||
      searchParams.get('error_code') ||
      hashParams.get('error') ||
      searchParams.get('error') ||
      ''
    )
      .trim()
      .toLowerCase();

    if (errCode) {
      if (errCode.includes('expired') || errCode.includes('otp')) {
        return {
          type: 'error',
          text: 'Tautan verifikasi sudah kedaluwarsa. Kirim ulang kode baru.',
        };
      }
      if (errCode.includes('access_denied')) {
        return {
          type: 'error',
          text: 'Permintaan autentikasi dibatalkan atau tidak valid.',
        };
      }
      return {
        type: 'error',
        text: 'Tautan autentikasi tidak valid. Coba masuk kembali.',
      };
    }

    const cbType = (hashParams.get('type') || searchParams.get('type') || '')
      .trim()
      .toLowerCase();
    if (cbType === 'signup' || cbType === 'email_change') {
      return {
        type: 'success',
        text: 'Email berhasil dikonfirmasi. Masuk dengan akun Anda.',
      };
    }
    if (cbType === 'recovery' || rawHash.toLowerCase().includes('reset-password')) {
      return {
        type: 'success',
        text: 'Sesi pemulihan terdeteksi. Lanjutkan pembaruan sandi.',
      };
    }
  } catch {
    return null;
  }

  return null;
}

export default function Auth({
  initialMode = 'login',
  theme = 'light',
  onToggleTheme,
  onBackHome,
  onModeChange,
  showAlert,
  onLoginSuccess,
}) {
  const [callbackNotice, setCallbackNotice] = useState(() => parseSafeCallbackNotice());
  const notifiedRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    if (callbackNotice?.text && !notifiedRef.current) {
      const cleanNotice = sanitizePlainText(callbackNotice.text, { maxLen: 180 });
      if (cleanNotice) {
        notifiedRef.current = true;
        showAlert?.(cleanNotice, callbackNotice.type === 'error' ? 'error' : 'sukses');
      }
    }

    const targetRoute =
      initialMode === 'register' || initialMode === 'register-eksternal'
        ? initialMode
        : 'login';
    const canonicalUrl = buildSafeRoutePath(targetRoute);

    if (isSupabaseAuthCallbackHash(window.location.hash)) {
      scrubAuthCallbackHash(canonicalUrl);
    } else if (hasAuthCallbackQueryParams(window.location.search)) {
      try {
        window.history.replaceState({ route: targetRoute }, '', canonicalUrl);
      } catch {
        // Abaikan jika browser membatasi history API
      }
    }
  }, [callbackNotice, initialMode, showAlert]);

  const handleSuccess = useCallback(() => {
    notifiedRef.current = false;
    setCallbackNotice(null);
    showAlert?.('Berhasil masuk.', 'sukses');
    onLoginSuccess?.();
  }, [showAlert, onLoginSuccess]);

  return (
    <div className="min-h-[calc(100dvh-36px)] flex flex-col justify-center px-4">
      {callbackNotice && (
        <div className="max-w-5xl w-full mx-auto mb-3 animate-fade-in">
          <div
            role={callbackNotice.type === 'error' ? 'alert' : 'status'}
            aria-live={callbackNotice.type === 'error' ? 'assertive' : 'polite'}
            className={`${
              callbackNotice.type === 'error' ? 'badge-danger' : 'badge-success'
            } px-4 py-3 rounded-xl text-xs font-bold flex items-center justify-between gap-2.5`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {callbackNotice.type === 'error' ? (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span>{callbackNotice.text}</span>
            </div>

            <button
              type="button"
              onClick={() => setCallbackNotice(null)}
              aria-label="Tutup pemberitahuan"
              className="w-9 h-9 rounded-full hover:bg-black/10 dark:hover:bg-white/10 flex items-center justify-center shrink-0 transition-colors duration-150 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <Login
        initialMode={initialMode}
        theme={theme}
        onToggleTheme={onToggleTheme}
        onBackHome={onBackHome}
        onModeChange={onModeChange}
        onLoginSuccess={handleSuccess}
      />
    </div>
  );
}