/** Who is asking: this computer by its own name, and holders of the key it made. */
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/** Asked from this computer by a local name, so a web site cannot pose as one (DNS rebinding). */
export function isLocal(request: IncomingMessage): boolean {
  const from = request.socket.remoteAddress ?? '';
  // HTTP/2, which the HTTPS server speaks, names the host differently. Every name given must be local.
  const names = [request.headers.host, request.headers[':authority']].filter((name) => name !== undefined).map(String);
  return (
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(from) &&
    names.length > 0 &&
    names.every((name) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(name))
  );
}

export function hasKey(url: URL, key: string): boolean {
  const given = Buffer.from(url.searchParams.get('key') ?? '');
  return given.length === Buffer.byteLength(key) && timingSafeEqual(given, Buffer.from(key));
}
