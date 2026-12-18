/** One line of JSON per transfer in stats/transfers.jsonl, for every route. */
import { appendFileSync, mkdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

/** The log stops growing here: anyone on the network can post, and must not be able to fill the disk. */
export const MAX_LOG_BYTES = 20 * 1024 * 1024;

export function appendStat(folder: string, entry: unknown): void {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw new Error('not an entry');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, 'transfers.jsonl');
  let size = 0;
  try {
    size = statSync(path).size;
  } catch {
    // Not written yet.
  }
  if (size > MAX_LOG_BYTES) return;
  // The time is the server's, whatever the sender claims.
  appendFileSync(path, JSON.stringify({ ...entry, savedAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
}

/** What kind of file it was, without saying which: "jpg", or "" if it has no extension. */
export function fileKind(name: string): string {
  const extension = extname(name).slice(1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(extension) ? extension : '';
}
