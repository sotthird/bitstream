/** Hands out the built pages of a release, and nothing outside their folder. */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

export function staticFiles(folder: string) {
  const root = resolve(folder);
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const fail = (status: number) => {
      response.statusCode = status;
      response.end();
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') return fail(405);
    let path: string;
    try {
      path = decodeURIComponent((request.url ?? '/').split('?')[0]!);
    } catch {
      return fail(400);
    }
    const file = join(root, path.endsWith('/') ? `${path}index.html` : path);
    if (!file.startsWith(root + sep) || path.includes('\0')) return fail(404);
    const found = await stat(file).catch(() => null);
    if (!found?.isFile()) return fail(404);
    response.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
    response.setHeader('Content-Length', found.size);
    // The pages change with an update while the address stays the same.
    response.setHeader('Cache-Control', 'no-cache');
    if (request.method === 'HEAD') return void response.end();
    createReadStream(file).on('error', () => response.destroy()).pipe(response);
  };
}
