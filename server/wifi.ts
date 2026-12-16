/**
 * The shared shelf: files put in shared/ from either device can be listed and downloaded
 * by the other. Every request needs the key made when the server started; only this
 * computer, asking by its own name, is told what it is.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, lstat, mkdir, readdir, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileKind } from './stats.ts';

export const MAX_FILE = 2 * 1024 ** 3;
/** Names of uploads still arriving start with this, and are never listed. */
const PARTIAL = '.part-';

/** What is noted about each file that goes through, whether or not it arrived. */
export interface WifiTransfer {
  route: 'wifi';
  direction: 'upload' | 'download';
  ok: boolean;
  fileKind: string;
  fileBytes: number;
  /** Bytes that actually moved: fewer than fileBytes if it broke off. */
  movedBytes: number;
  seconds: number;
  bytesPerSecond: number;
  /** False for another device, true for this computer. */
  local: boolean;
  device: string;
}

type Record = (transfer: WifiTransfer) => void;

export interface SharedFile {
  name: string;
  size: number;
  modified: number;
}

/** A name that stays inside the folder, is not hidden and fits the file system. */
export function safeName(name: string): string {
  let safe = name.replace(/[/\\\x00-\x1f\x7f]/g, '_').replace(/^\.+/, '_');
  // File systems limit the bytes, not the characters; keep the extension.
  const dot = safe.lastIndexOf('.');
  const extension = dot > 0 && safe.length - dot <= 12 ? safe.slice(dot) : '';
  let stem = [...safe.slice(0, safe.length - extension.length)];
  while (Buffer.byteLength(stem.join('') + extension) > 200) stem = stem.slice(0, -1);
  safe = stem.join('') + extension;
  return safe || 'file';
}

function send(response: ServerResponse, status: number, body?: unknown): void {
  response.statusCode = status;
  response.setHeader('Cache-Control', 'no-store');
  if (body === undefined) return void response.end();
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(body));
}

/** Asked from this computer by a local name, so a web site cannot pose as one (DNS rebinding). */
export function isLocal(request: IncomingMessage): boolean {
  const from = request.socket.remoteAddress ?? '';
  // HTTP/2, which the HTTPS server speaks, names the host differently.
  const host = String(request.headers.host ?? request.headers[':authority'] ?? '');
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(from) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
}

export function hasKey(url: URL, key: string): boolean {
  const given = Buffer.from(url.searchParams.get('key') ?? '');
  return given.length === Buffer.byteLength(key) && timingSafeEqual(given, Buffer.from(key));
}

async function list(folder: string): Promise<SharedFile[]> {
  const names = await readdir(folder).catch(() => []);
  const files = await Promise.all(
    names.map(async (name) => {
      // Links are left out: they could point anywhere on the computer.
      const found = name.startsWith('.') ? null : await lstat(join(folder, name)).catch(() => null);
      return found?.isFile() ? { name, size: found.size, modified: found.mtimeMs } : null;
    }),
  );
  return files.filter((f) => f !== null).sort((a, b) => b.modified - a.modified);
}

/** Times a transfer from now; the returned function records how it ended. */
function timer(record: Record, direction: WifiTransfer['direction'], name: string, fileBytes: number, request: IncomingMessage) {
  const started = performance.now();
  // Read now: a broken connection no longer knows its address.
  const local = isLocal(request);
  return (ok: boolean, movedBytes: number) => {
    const seconds = (performance.now() - started) / 1000;
    try {
      record({
        route: 'wifi',
        direction,
        ok,
        fileKind: fileKind(name),
        fileBytes,
        movedBytes,
        seconds,
        bytesPerSecond: movedBytes / Math.max(seconds, 0.001),
        local,
        device: String(request.headers['user-agent'] ?? '').slice(0, 200),
      });
    } catch {
      // The figures are an extra: failing to save them must not fail the transfer.
    }
  };
}

/** Gives the upload its name, or the next free one: nothing is ever written over. */
async function keep(folder: string, partial: string, name: string): Promise<string> {
  const dot = name.lastIndexOf('.');
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${extension}`;
    try {
      await link(partial, join(folder, candidate));
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

async function upload(folder: string, name: string, size: number, limit: number, record: Record, request: IncomingMessage, response: ServerResponse) {
  const length = Number(request.headers['content-length'] ?? NaN);
  if (!Number.isInteger(length)) return send(response, 411);
  const ended = timer(record, 'upload', name, length, request);
  if (length > limit) {
    ended(false, 0);
    return send(response, 413);
  }
  // The page says how big the file is; a browser that drops the contents is caught here.
  if (length === 0 || length !== size) {
    ended(false, 0);
    return send(response, 400);
  }
  await mkdir(folder, { recursive: true });
  const partial = join(folder, PARTIAL + randomBytes(8).toString('hex'));
  let arrived = 0;
  const count = new Transform({
    transform(chunk: Buffer, _, done) {
      arrived += chunk.length;
      done(arrived > length ? new Error('More than announced') : null, chunk);
    },
  });
  let ok = false;
  try {
    await pipeline(request, count, createWriteStream(partial, { flags: 'wx' }));
    // A broken-off HTTP/2 upload can look finished, so the length decides.
    if (arrived !== length) return send(response, 400);
    const kept = await keep(folder, partial, name);
    ok = true;
    send(response, 201, { name: kept });
  } catch {
    send(response, 500);
  } finally {
    await rm(partial, { force: true });
    ended(ok, arrived);
  }
}

async function download(folder: string, name: string, record: Record, request: IncomingMessage, response: ServerResponse) {
  const path = join(folder, name);
  const found = name === safeName(name) ? await lstat(path).catch(() => null) : null;
  if (!found?.isFile()) return send(response, 404);
  // Always a download, never shown: an uploaded web page must not run as part of this site.
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  const ended = timer(record, 'download', name, found.size, request);
  let sent = 0;
  const count = new Transform({
    transform(chunk: Buffer, _, done) {
      sent += chunk.length;
      done(null, chunk);
    },
  });
  response.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': found.size,
    'Content-Disposition': `attachment; filename*=UTF-8''${encoded}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  const finished = await pipeline(createReadStream(path), count, response).then(
    () => true,
    () => false,
  );
  ended(finished && !request.aborted && sent === found.size, sent);
}

/** Handles what is under /api/wifi/: GET key, GET files, POST files?name=, GET file?name=. */
export function wifiHandler(folder: string, key = randomBytes(16).toString('hex'), limit = MAX_FILE, record: Record = () => {}) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://unused');
    const route = `${request.method} ${url.pathname}`;
    if (route === 'GET /key') return isLocal(request) ? send(response, 200, { key }) : send(response, 403);

    if (!hasKey(url, key)) return send(response, 403);
    const name = url.searchParams.get('name') ?? '';
    try {
      if (route === 'GET /files') return send(response, 200, await list(folder));
      if (route === 'POST /files') return await upload(folder, safeName(name), Number(url.searchParams.get('size')), limit, record, request, response);
      if (route === 'GET /file') return await download(folder, name, record, request, response);
      send(response, 404);
    } catch {
      if (!response.headersSent) send(response, 500);
    }
  };
}
