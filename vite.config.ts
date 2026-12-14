import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type Plugin } from 'vite';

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

/** This computer's address on the local network, skipping VPN and container interfaces. */
function lanAddress(): string {
  const found = Object.entries(networkInterfaces())
    .filter(([name]) => !/^(lo|docker|br-|veth|virbr|tailscale|tun|wg)/.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .find((a) => a.family === 'IPv4' && !a.internal);
  return found?.address ?? '';
}

export default defineConfig(({ mode }) => ({
  // Only for local phone testing: a build for hosting must not contain a private address.
  define: { __LAN_ADDRESS__: JSON.stringify(mode === 'phone' ? lanAddress() : '') },
  // Relative paths, so the site works under any folder (for example GitHub Pages).
  base: './',
  // "phone" mode serves HTTPS with a self-signed certificate: iOS needs it for the camera.
  plugins: [offline(), ...(mode === 'phone' ? [basicSsl()] : [])],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    rollupOptions: { input: ['index.html', 'send.html', 'receive.html'] },
  },
}));
