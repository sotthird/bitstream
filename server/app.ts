/**
 * What the server does besides handing out the pages. Used by the server of a release
 * (serve.ts) and by Vite's while developing (vite.config.ts), so the two cannot drift apart.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { airdropHandler } from './airdrop.ts';
import { configFolder } from './paths.ts';
import { startShelf } from './shelf.ts';
import { appendStat } from './stats.ts';

export type Handler = (request: IncomingMessage, response: ServerResponse, next: () => void) => void;
/** A path, and what answers under it. The path is taken off the request before it gets there. */
export type Route = [string, Handler];

/**
 * Headers for the local servers. Other sites may not frame the pages (the computer's Accept
 * buttons must not be click-jacked), and a page does not tell where it was opened from, since
 * the Wi-Fi addresses carry a key or a token.
 */
export const protect: Handler = (_request, response, next) => {
  response.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'");
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  next();
};

/**
 * Appends the figures the phone posts after a transfer to transfers.jsonl. Off unless asked
 * for. Anyone on the network can post, so entries are small and checked.
 */
export function saveStats(folder: string): Handler {
  return (request, response, next) => {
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
}

export interface AppOptions {
  shared: string;
  /** Where to record transfers; null records nothing. */
  stats: string | null;
  /** The certificate of the local authority, offered to phones, if there is one. */
  ca?: Buffer;
  /** Whether the AirDrop page's controls are served. A release leaves them out. */
  airdrop: boolean;
  /** The Wi-Fi server's program, if not where a checkout builds it. */
  binary?: string;
}

/** The Wi-Fi shelf and, for a checkout, AirDrop. `attach` starts it beside a listening server. */
export function createApp({ shared, stats, ca, airdrop, binary }: AppOptions) {
  const key = randomBytes(16).toString('hex');
  const shelf = startShelf({ shared, stats: stats ?? '', name: hostname().slice(0, 40), key, trust: join(configFolder(), 'trusted.json'), binary });
  const routes: Route[] = [['/api/wifi', (request, response) => shelf.handle(request, response)]];
  if (stats) routes.push(['/stats', saveStats(stats)]);
  // The authority's certificate alone, for a phone to install. Its key is never served.
  if (ca) {
    routes.push(['/bitstream-ca.crt', (_request, response) => {
      response.setHeader('Content-Type', 'application/x-x509-ca-cert');
      response.end(ca);
    }]);
  }
  if (airdrop) {
    // The pause lets connected devices learn that the computer is about to leave.
    const handler = airdropHandler(shared, key, undefined, 2500);
    routes.push(['/api/away', (_request, response) => {
      void handler.away().catch(() => 0).then((seconds) => {
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ seconds }));
      });
    }]);
    routes.push(['/api/airdrop', (request, response) => void handler(request, response)]);
  }

  /** Starts the shelf once the port is known, which it tells the other computers. */
  function attach(server: Server, listening: (port: number) => void): void {
    const begin = () => {
      const { port } = server.address() as { port: number };
      void shelf.start(port);
      listening(port);
    };
    if (server.listening) begin();
    else server.once('listening', begin);
    server.once('close', shelf.stop);
    process.once('exit', shelf.stop);
    // Node gives a request five minutes; a large file over a weak signal takes longer.
    server.requestTimeout = 60 * 60 * 1000;
    // HTTP/2 lets a sender have only 64 KB in flight at first, which on Wi-Fi caps an upload well
    // below what the air allows. Phones send several files at once, so give each connection room.
    server.on('session', (session: { setLocalWindowSize?: (size: number) => void }) => session.setLocalWindowSize?.(16 * 1024 * 1024));
  }

  return { routes, attach };
}
