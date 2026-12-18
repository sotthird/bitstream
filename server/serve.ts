/**
 * The server of a release: the built pages over HTTPS, and the Wi-Fi shelf. It needs only
 * Node, openssl and the files beside it, which packaging/build.sh puts there.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createSecureServer } from 'node:http2';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { qrModules } from '../src/core/qr.ts';
import { loadRust } from '../src/core/rust.ts';
import { createApp, protect, type Route } from './app.ts';
import { command, issueCertificate, selfSigned } from './cert.ts';
import { lanAddress } from './network.ts';
import { staticFiles } from './static.ts';
import { terminalQr } from './terminal-qr.ts';

/** The folder of the release, which holds this program. */
const HERE = fileURLToPath(new URL('./', import.meta.url));

function downloads(): string {
  return join(process.env.XDG_DOWNLOAD_DIR || join(homedir(), 'Downloads'), 'Bitstream');
}

async function serve(open: boolean): Promise<void> {
  const data = process.env.BITSTREAM_DATA || join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'bitstream');
  const shared = process.env.BITSTREAM_SHARED || downloads();
  const stats = process.env.BITSTREAM_STATS === '1' ? join(data, 'stats') : null;
  const port = Number(process.env.BITSTREAM_PORT || 4173);
  const lan = lanAddress();
  const issued = issueCertificate(lan);
  const { key, cert } = issued ?? selfSigned(lan);
  const app = createApp({ shared, stats, ca: issued?.ca, airdrop: false, binary: join(HERE, 'bitstream-shelf') });

  const files = staticFiles(join(HERE, 'web'));
  // What the pages can only learn where they are run, not where they were built.
  const host = `globalThis.BITSTREAM_LAN=${JSON.stringify(lan)};globalThis.BITSTREAM_STATS=${!!stats};`;
  const routes: Route[] = [
    ['/host.js', (_request, response) => {
      response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      response.setHeader('Cache-Control', 'no-store');
      response.end(host);
    }],
    ...app.routes,
  ];
  const handle = (request: IncomingMessage, response: ServerResponse) =>
    protect(request, response, () => {
      const url = request.url ?? '/';
      const route = routes.find(([path]) => url === path || url.startsWith(`${path}/`) || url.startsWith(`${path}?`));
      if (!route) return void files(request, response);
      request.url = url.slice(route[0].length) || '/';
      if (request.url.startsWith('?')) request.url = `/${request.url}`;
      route[1](request, response, () => void files(request, response));
    });
  const server = createSecureServer({ key, cert, allowHTTP1: true }, handle as never) as unknown as Server;
  server.on('error', (error: NodeJS.ErrnoException) => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Is Bitstream already running?` : error.message);
    process.exit(1);
  });

  app.attach(server, () => void announce(lan, port, shared, open));
  server.listen(port, '0.0.0.0');
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit(0));
}

async function announce(lan: string, port: number, shared: string, open: boolean): Promise<void> {
  const here = `https://localhost:${port}/`;
  console.log(`Bitstream is running.\n  On this computer: ${here}\n  Files arrive in:  ${shared}\n  Stop it with Ctrl+C.`);
  if (lan) {
    const url = `https://${lan}:${port}/`;
    await loadRust(new Uint8Array(readFileSync(join(HERE, 'bitstream_core.wasm'))));
    console.log(`\n  Scan with the phone to open ${url}\n\n${terminalQr(qrModules(new TextEncoder().encode(url)))}\n`);
  } else console.log('\n  No network found: connect to Wi-Fi and start again to reach this from a phone.');
  if (open) execFile('xdg-open', [here], () => {});
}

const [first, second] = process.argv.slice(2);
if (first === 'cert') command(second);
else void serve(first !== '--no-browser' && !process.env.BITSTREAM_NO_BROWSER);
