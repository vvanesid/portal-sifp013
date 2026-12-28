import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import uploadAvatarHandler from './api/upload-avatar.js';

const DEV_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

const NO_CACHE_HEADER = 'no-cache, no-store, must-revalidate';

function applyPwaHeaders(req, res, next) {
  const pathname = String(req.url || '').split('?')[0];

  if (pathname === '/manifest.webmanifest') {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', NO_CACHE_HEADER);
  } else if (pathname === '/sw.js') {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Cache-Control', NO_CACHE_HEADER);
  } else if (pathname === '/offline.html' || pathname === '/theme-init.js') {
    res.setHeader('Cache-Control', NO_CACHE_HEADER);
  }

  next();
}

function pwaStaticHeadersPlugin() {
  return {
    name: 'pwa-static-headers-middleware',
    configureServer(server) {
      server.middlewares.use(applyPwaHeaders);
    },
    configurePreviewServer(server) {
      server.middlewares.use(applyPwaHeaders);
    },
  };
}

function localApiUploadPlugin() {
  return {
    name: 'local-api-upload-middleware',
    configureServer(server) {
      server.middlewares.use('/api/upload-avatar', async (req, res, next) => {
        if (req.url && req.url !== '/' && !req.url.startsWith('/?')) {
          return next();
        }

        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');

        res.status = (code) => {
          if (!res.headersSent) {
            res.statusCode = code;
          }
          return res;
        };

        res.json = (payload) => {
          if (res.writableEnded) return res;
          if (!res.headersSent) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
          }
          res.end(JSON.stringify(payload));
          return res;
        };

        const origin = String(req.headers.origin || '').trim();
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
        if (origin && host) {
          try {
            const parsedOrigin = new URL(origin);
            if (parsedOrigin.host.toLowerCase() !== host.toLowerCase()) {
              return res.status(403).json({ error: 'Origin tidak diizinkan.' });
            }
          } catch {
            return res.status(403).json({ error: 'Origin tidak valid.' });
          }
        }

        try {
          await uploadAvatarHandler(req, res);
        } catch {
          if (!res.headersSent && !res.writableEnded) {
            res.status(500).json({ error: 'Terjadi kesalahan server.' });
          }
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const serverEnvKeys = [
    'IMGBB_API_KEY',
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'VITE_SUPABASE_URL',
    'VITE_SUPABASE_ANON_KEY',
    'ALLOWED_ORIGINS',
    'VITE_ALLOWED_ORIGINS',
  ];

  for (const key of serverEnvKeys) {
    if (env[key] && !process.env[key]) {
      process.env[key] = env[key];
    }
  }

  return {
    plugins: [react(), tailwindcss(), pwaStaticHeadersPlugin(), localApiUploadPlugin()],
    server: {
      headers: DEV_SECURITY_HEADERS,
    },
    preview: {
      headers: DEV_SECURITY_HEADERS,
    },
    build: {
      target: 'es2022',
      sourcemap: false,
      cssCodeSplit: false,
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalizedId = id.replace(/\\/g, '/');
            if (!normalizedId.includes('/node_modules/')) return undefined;

            if (
              normalizedId.includes('/node_modules/react/') ||
              normalizedId.includes('/node_modules/react-dom/') ||
              normalizedId.includes('/node_modules/scheduler/')
            ) {
              return 'vendor-react';
            }

            if (normalizedId.includes('/node_modules/@supabase/')) {
              return 'vendor-supabase';
            }

            if (normalizedId.includes('/node_modules/lucide-react/')) {
              return 'vendor-icons';
            }

            if (
              normalizedId.includes('/node_modules/html2pdf.js/') ||
              normalizedId.includes('/node_modules/jspdf/') ||
              normalizedId.includes('/node_modules/html2canvas/')
            ) {
              return 'vendor-pdf';
            }

            return undefined;
          },
        },
      },
    },
  };
});