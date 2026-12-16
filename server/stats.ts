/** One line of JSON per transfer in stats/transfers.jsonl, for every route. */
import { appendFileSync, mkdirSync } from 'node:fs';
import { extname, join } from 'node:path';

export function appendStat(folder: string, entry: object): void {
  mkdirSync(folder, { recursive: true });
  appendFileSync(join(folder, 'transfers.jsonl'), JSON.stringify({ savedAt: new Date().toISOString(), ...entry }) + '\n');
}

/** What kind of file it was, without saying which: "jpg", or "" if it has no extension. */
export function fileKind(name: string): string {
  const extension = extname(name).slice(1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(extension) ? extension : '';
}
