/** The list of shared files, and the key that lets a page reach it: the Wi-Fi and AirDrop pages. */
import type { SharedFile } from '../../server/wifi';
import { $, formatSize } from './common';
import { fileIcon, fly, icon, slideIn } from './effects';

let key = '';

export function api(path: string, params: Record<string, string> = {}): URL {
  const url = new URL(`api/${path}`, location.href);
  url.search = new URLSearchParams({ ...params, key }).toString();
  return url;
}

/** The computer asks the server; the phone gets it in the address it scanned. */
export async function findKey(): Promise<{ computer: boolean; key: string }> {
  const reply = await fetch(new URL('api/wifi/key', location.href)).catch(() => null);
  const computer = !!reply?.ok;
  key = computer ? ((await reply!.json()) as { key: string }).key : (new URLSearchParams(location.hash.slice(1)).get('key') ?? '');
  return { computer, key };
}

let listed = '';
/** Names already seen, so that what arrives afterwards can be pointed out. */
let known: Set<string> | null = null;
const fresh = new Set<string>();

/** Redraws the list if it changed, and answers with the names that have just arrived. */
export async function refreshFiles(source: Element): Promise<string[]> {
  const status = $('status');
  const reply = await fetch(api('wifi/files')).catch(() => null);
  if (!reply?.ok) {
    status.textContent =
      reply?.status === 403
        ? 'This link has expired. Scan the code on the computer’s Wi-Fi page again.'
        : 'Cannot reach the computer. Check that both are on the same Wi-Fi and the server is running.';
    status.hidden = false;
    return [];
  }
  status.hidden = true;
  $('shelf').hidden = false;
  const body = await reply.text();
  if (body === listed) return []; // leave the buttons alone while nothing changes
  listed = body;
  const shared = JSON.parse(body) as SharedFile[];
  const added = known ? shared.filter(({ name }) => !known!.has(name)).map(({ name }) => name) : [];
  known = new Set(shared.map(({ name }) => name));
  for (const name of added) fresh.add(name);
  $('empty').hidden = shared.length > 0;
  const arriving: Element[] = [];
  $('files').replaceChildren(
    ...shared.map(({ name, size }) => {
      const link = document.createElement('a');
      link.className = 'button';
      link.href = api('wifi/file', { name }).href;
      link.download = name;
      const label = document.createElement('span');
      label.textContent = name;
      const detail = document.createElement('small');
      detail.textContent = fresh.has(name) ? `New · ${formatSize(size)}` : formatSize(size);
      link.append(fileIcon(name), label, detail, icon('download', 'get'));
      link.classList.toggle('new', fresh.has(name));
      const item = document.createElement('li');
      item.append(link);
      if (added.includes(name)) arriving.push(item);
      return item;
    }),
  );
  slideIn(arriving);
  if (arriving[0]) fly(source, arriving[0]);
  return added;
}
