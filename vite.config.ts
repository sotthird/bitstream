import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type Plugin } from 'vite';
import { createApp, protect, saveStats } from './server/app.ts';
import { issueCertificate } from './server/cert.ts';
import { lanAddress } from './server/network.ts';
import { terminalQr } from './server/terminal-qr.ts';
import { qrModules } from './src/core/qr.ts';
import { loadRust } from './src/core/rust.ts';

/**
 * The worker for `npm run phone`, where nothing is cached: Safari can send uploads empty
 * when they pass through a worker. It also takes over from a caching one installed before.
 */
const NO_CACHE = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).then(() => self.clients.claim())));
`;

/** Where shared files and figures go: the project folder, unless told otherwise. */
const DATA = process.env.BITSTREAM_DATA || fileURLToPath(new URL('./', import.meta.url));
const SHARED = process.env.BITSTREAM_SHARED || join(DATA, 'shared');
/** Transfer figures are recorded only when asked for. */
const STATS = process.env.BITSTREAM_STATS === '1' ? join(DATA, 'stats') : null;
/** Set below once the mode is known: only "phone" runs the Wi-Fi server. */
const PHONE = { enabled: false };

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

/** The same server features as a release (server/app.ts), on Vite's preview server. */
function wifi(ca: Buffer | undefined): Plugin {
  return {
    name: 'wifi',
    configureServer: (server) => {
      server.middlewares.use(protect);
      if (STATS) server.middlewares.use('/stats', saveStats(STATS));
    },
    configurePreviewServer(server) {
      server.middlewares.use(protect);
      if (!ca && !PHONE.enabled) return;
      const app = createApp({ shared: SHARED, stats: STATS, ca, airdrop: true });
      for (const [path, handler] of app.routes) server.middlewares.use(path, handler);
      app.attach(server.httpServer as Server, (port) => void printCode(port));
    },
  };
}

/** The address for the phone as a code in the terminal, so that nobody has to type it. */
async function printCode(port: number): Promise<void> {
  const lan = lanAddress();
  if (!lan) return;
  const url = `https://${lan}:${port}/`;
  await loadRust(new Uint8Array(readFileSync(new URL('./src/core/bitstream_core.wasm', import.meta.url))));
  console.log(`\n  Scan with the phone to open ${url}\n\n${terminalQr(qrModules(new TextEncoder().encode(url)))}\n`);
}

/**
 * A release is built once and runs on any computer: the pages ask host.js, which its server
 * writes, for the address. It has no AirDrop, so the home page's tile for that stays out.
 */
function release(): Plugin {
  return {
    name: 'release',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => ({
        html: html.replace('<a class="route light"', '<a hidden class="route light"'),
        tags: [{ tag: 'script', attrs: { src: './host.js' }, injectTo: 'head-prepend' }],
      }),
    },
  };
}

export default defineConfig(({ mode, command, isSsrBuild }) => {
  // With an authority of its own (server/cert.ts) there is no warning; without, a self-signed one.
  const issued = mode === 'phone' ? issueCertificate(lanAddress()) : null;
  PHONE.enabled = mode === 'phone';
  const released = mode === 'release';
  return {
  ...(process.env.BITSTREAM_DATA ? { cacheDir: join(DATA, 'vite') } : {}),
  ...(issued ? { preview: { https: { key: issued.key, cert: issued.cert } } } : {}),
  // Only for local phone testing: a build for hosting must not contain a private address.
  define: {
    __LAN_ADDRESS__: released ? 'globalThis.BITSTREAM_LAN' : JSON.stringify(mode === 'phone' ? lanAddress() : ''),
    __SAVE_STATS__: released ? 'globalThis.BITSTREAM_STATS' : JSON.stringify(!!STATS && (mode === 'phone' || command === 'serve')),
    __WIFI__: JSON.stringify(mode === 'phone' || released),
  },
  // Relative paths, so the site works under any folder (for example GitHub Pages).
  base: './',
  // "phone" mode serves HTTPS with a self-signed certificate: iOS needs it for the camera.
  plugins: [
    // The server's own bundle is not a site: it gets no worker and no host.js.
    ...(isSsrBuild ? [] : [offline(mode !== 'phone' && !released)]),
    wifi(issued?.ca),
    ...(released && !isSsrBuild ? [release()] : []),
    ...(mode === 'phone' && !issued ? [basicSsl()] : []),
  ],
  // The development server can read the project folder; keep what was shared out of it.
  server: { fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/shared/**'] } },
  worker: { format: 'es' },
  ssr: { noExternal: true },
  build: isSsrBuild
    ? { target: 'node22', copyPublicDir: false }
    : { target: 'es2022', rollupOptions: { input: ['index.html', 'send.html', 'receive.html', 'wifi.html', 'airdrop.html'] } },
  };
});
