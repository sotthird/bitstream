import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { hostname, networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type Connect, type Plugin } from 'vite';
import { airdropHandler } from './server/airdrop.ts';
import { startShelf } from './server/shelf.ts';
import { appendStat } from './server/stats.ts';

/**
 * The worker for `npm run phone`, where nothing is cached: Safari can send uploads empty
 * when they pass through a worker. It also takes over from a caching one installed before.
 */
const NO_CACHE = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).then(() => self.clients.claim())));
`;

/** Writes sw.js listing every built file, so a hosted site works offline once visited. */
function offline(cache: boolean): Plugin {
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
        source: !cache ? NO_CACHE : `const CACHE = 'bitstream-${version}';
const FILES = ${JSON.stringify(files)};
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true, ignoreVary: true }).then((hit) => hit || fetch(e.request)));
});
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
    // Our own pages post from the address they were served from; a page from another site may not.
    const origin = request.headers.origin;
    if (origin && URL.parse(origin)?.host !== String(request.headers.host ?? request.headers[':authority'] ?? '')) {
      response.statusCode = 403;
      return void response.end();
    }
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

/**
 * Headers for the local servers. Other sites may not frame the pages (the computer's Accept
 * buttons must not be click-jacked), and a page does not tell where it was opened from, since
 * the Wi-Fi addresses carry a key or a token.
 */
function protect(): Plugin {
  const headers: Connect.NextHandleFunction = (_request, response, next) => {
    response.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'");
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    next();
  };
  return {
    name: 'protect',
    configureServer: (server) => void server.middlewares.use(headers),
    configurePreviewServer: (server) => void server.middlewares.use(headers),
  };
}

/**
 * The shared shelf behind the Wi-Fi page, a program in Rust (shelf/) that this passes requests
 * to (server/shelf.ts), and the AirDrop page that fills the shelf (server/airdrop.ts).
 */
function wifi(): Plugin {
  return {
    name: 'wifi',
    configurePreviewServer(server) {
      const stats = fileURLToPath(new URL('./stats/', import.meta.url));
      const shared = fileURLToPath(new URL('./shared/', import.meta.url));
      const key = randomBytes(16).toString('hex');
      const shelf = startShelf({ shared, stats, name: hostname().slice(0, 40), key });
      server.middlewares.use('/api/wifi', (request, response) => shelf.handle(request, response));
      const airdrop = airdropHandler(shared, key);
      server.middlewares.use('/api/airdrop', (request, response) => void airdrop(request, response));
      const http = server.httpServer as Server;
      // The shelf tells the other computers which port the pages are on, so it starts once that is known.
      const begin = () => void shelf.start((http.address() as { port: number }).port);
      if (http.listening) begin();
      else http.once('listening', begin);
      http.once('close', shelf.stop);
      process.once('exit', shelf.stop);
      // Node gives a request five minutes; a large file over a weak signal takes longer.
      http.requestTimeout = 60 * 60 * 1000;
      // HTTP/2 lets a sender have only 64 KB in flight at first, which on Wi-Fi caps an upload well
      // below what the air allows. Phones send several files at once, so give each connection room.
      http.on('session', (session: { setLocalWindowSize?: (size: number) => void }) => session.setLocalWindowSize?.(16 * 1024 * 1024));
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
  plugins: [offline(mode !== 'phone'), protect(), saveStats(), ...(mode === 'phone' ? [wifi(), basicSsl()] : [])],
  // The development server can read the project folder; keep what was shared out of it.
  server: { fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/shared/**'] } },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    rollupOptions: { input: ['index.html', 'send.html', 'receive.html', 'wifi.html', 'airdrop.html'] },
  },
}));
