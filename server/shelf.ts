/**
 * Starts the Wi-Fi shelf, a program written in Rust (shelf/), and passes the requests under
 * /api/wifi/ on to it. The files move through that program: streamed to and from disk, a
 * thread to each request. This server only says who asked, in headers that carry a secret
 * known to it and to the program alone, since the program cannot see the connection itself.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Agent, request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';

export const BINARY = fileURLToPath(new URL(`../shelf/target/release/bitstream-shelf${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url));

export interface ShelfOptions {
  shared: string;
  stats: string;
  /** What this computer is called to the others. */
  name: string;
  key: string;
  /** File that remembers the trusted devices. */
  trust?: string;
  /** Bytes allowed for one file. */
  limit?: number;
  binary?: string;
}

/** Headers that belong to one connection, not to the request that is passed on. */
const ONE_CONNECTION = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer', 'host']);

export function startShelf(options: ShelfOptions) {
  const secret = randomBytes(24).toString('hex');
  const binary = options.binary ?? BINARY;
  const agent = new Agent({ keepAlive: true, maxSockets: 128 });
  let child: ChildProcess | null = null;
  let port = 0;

  /** Starts the program, once the port the pages are served on is known. Resolves when it listens. */
  function start(publicPort: number): Promise<void> {
    if (!existsSync(binary)) {
      console.error('The Wi-Fi shelf is not built. Run: npm run build:shelf');
      return Promise.resolve();
    }
    const args = ['--shared', options.shared, '--stats', options.stats, '--name', options.name, '--public-port', String(publicPort)];
    if (options.trust) args.push('--trust', options.trust);
    if (options.limit) args.push('--limit', String(options.limit));
    child = spawn(binary, args, {
      env: { ...process.env, BITSTREAM_SECRET: secret, BITSTREAM_KEY: options.key },
      // Its input stays open for as long as this server runs; when it closes, the program ends.
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    child.on('exit', () => {
      port = 0;
      child = null;
    });
    return new Promise((resolve) => {
      let heard = '';
      child!.stdout!.on('data', (chunk: Buffer) => {
        heard += chunk.toString();
        const found = /LISTENING (\d+)/.exec(heard);
        if (found && !port) {
          port = Number(found[1]);
          resolve();
        }
      });
      child!.on('exit', () => resolve());
    });
  }

  function stop(): void {
    child?.kill();
    agent.destroy();
  }

  function fail(response: ServerResponse, status: number): void {
    if (response.headersSent) return void response.destroy();
    response.statusCode = status;
    response.setHeader('Cache-Control', 'no-store');
    response.end();
  }

  function handle(request: IncomingMessage, response: ServerResponse): void {
    if (!port) return fail(response, 503);
    const headers: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(request.headers)) {
      // Whatever the other side says about who it is must not be taken for what we say.
      if (value === undefined || name.startsWith(':') || name.startsWith('x-bitstream-') || ONE_CONNECTION.has(name)) continue;
      headers[name] = value;
    }
    headers['x-bitstream-secret'] = secret;
    headers['x-bitstream-remote'] = request.socket.remoteAddress ?? '';
    // Where a request names its host twice (HTTP/2 and Host), the two must agree, or it names none.
    const authority = request.headers[':authority'];
    const host = request.headers.host;
    headers['x-bitstream-host'] = authority !== undefined && host !== undefined && String(authority) !== String(host) ? '' : String(authority ?? host ?? '');

    const upstream = httpRequest({ host: '127.0.0.1', port, method: request.method, path: request.url, headers, agent }, (answer) => {
      const sent: OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(answer.headers)) if (!ONE_CONNECTION.has(name) && value !== undefined) sent[name] = value;
      response.writeHead(answer.statusCode ?? 502, sent);
      answer.pipe(response);
      // A download the other side gives up on is given up here too.
      response.on('close', () => answer.destroy());
    });
    upstream.on('error', () => fail(response, 502));
    // An upload that breaks off breaks off the same way for the program, which then discards it.
    response.on('close', () => {
      if (!response.writableFinished) upstream.destroy();
    });
    request.on('error', () => upstream.destroy());
    request.on('aborted', () => upstream.destroy());
    // Over HTTP/2 a cancelled upload also "ends": ending it here would leave the program
    // waiting for the rest, with the part that arrived left on disk.
    request.pipe(upstream, { end: false });
    request.on('end', () => (request.aborted ? upstream.destroy() : upstream.end()));
  }

  return { start, stop, handle, running: () => port !== 0 };
}
