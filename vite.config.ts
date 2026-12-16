import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type Connect, type Plugin } from 'vite';
import { appendStat } from './server/stats.ts';
import { MAX_FILE, wifiHandler } from './server/wifi.ts';

/** Writes sw.js listing every built file, so both pages work offline once visited. */
function offline(): Plugin {
  return {
    name: 'offline',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const files = ['./', ...Object.keys(bundle)];
      const version = createHash('sha256').update(files.join()).update(JSON.stringify(bundle['index.html'] ?? '')).digest('hex').slice(0, 10);
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: `const CACHE = 'bitstream-${version}';
const FILES = ${JSON.stringify(files)};
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))));
self.addEventListener('fetch', (e) => e.respondWith(
  caches.match(e.request, { ignoreSearch: true, ignoreVary: true }).then((hit) => hit || fetch(e.request))));
`,
      });
    },
  };
}

/**
 * Appends the figures the phone posts after a transfer to stats/transfers.jsonl. Part of
 * the local servers only: anyone on the network can post, so entries are small and checked.
 */
function saveStats(): Plugin {
  const folder = fileURLToPath(new URL('./stats/', import.meta.url));
  const receive: Connect.NextHandleFunction = (request, response, next) => {
    if (request.method !== 'POST') return next();
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
      if (body.length > 10_000) request.destroy();
    });
    request.on('end', () => {
      try {
        appendStat(folder, JSON.parse(body));
        response.statusCode = 204;
      } catch {
        response.statusCode = 400;
      }
      response.end();
    });
  };
  return {
    name: 'save-stats',
    configureServer: (server) => void server.middlewares.use('/stats', receive),
    configurePreviewServer: (server) => void server.middlewares.use('/stats', receive),
  };
}

/** The shared shelf behind the Wi-Fi page (server/wifi.ts). */
function wifi(): Plugin {
  return {
    name: 'wifi',
    configurePreviewServer(server) {
      const stats = fileURLToPath(new URL('./stats/', import.meta.url));
      const shared = fileURLToPath(new URL('./shared/', import.meta.url));
      const handle = wifiHandler(shared, undefined, MAX_FILE, (transfer) => appendStat(stats, transfer));
      server.middlewares.use('/api/wifi', (request, response) => void handle(request, response));
      // Node gives a request five minutes; a large file over a weak signal takes longer.
      (server.httpServer as Server).requestTimeout = 60 * 60 * 1000;
    },
  };
}

/** This computer's address on the local network, skipping VPN and container interfaces. */
function lanAddress(): string {
  const found = Object.entries(networkInterfaces())
    .filter(([name]) => !/^(lo|docker|br-|veth|virbr|tailscale|tun|wg)/.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .find((a) => a.family === 'IPv4' && !a.internal);
  return found?.address ?? '';
}

export default defineConfig(({ mode, command }) => ({
  // Only for local phone testing: a build for hosting must not contain a private address.
  define: {
    __LAN_ADDRESS__: JSON.stringify(mode === 'phone' ? lanAddress() : ''),
    // A hosted build has no server to take them.
    __SAVE_STATS__: JSON.stringify(mode === 'phone' || command === 'serve'),
    __WIFI__: JSON.stringify(mode === 'phone'),
  },
  // Relative paths, so the site works under any folder (for example GitHub Pages).
  base: './',
  // "phone" mode serves HTTPS with a self-signed certificate: iOS needs it for the camera.
  plugins: [offline(), saveStats(), ...(mode === 'phone' ? [wifi(), basicSsl()] : [])],
  // The development server can read the project folder; keep what was shared out of it.
  server: { fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/shared/**'] } },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    rollupOptions: { input: ['index.html', 'send.html', 'receive.html', 'wifi.html'] },
  },
}));
