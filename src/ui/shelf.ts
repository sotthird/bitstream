/**
 * The list of shared files, and what lets a page reach it: the Wi-Fi and AirDrop pages. This
 * computer has a key. Another device has a token, given once the person at the computer
 * accepted it, and kept so that a refresh does not lose it.
 */
import { $, formatSize } from './common';
import { fileIcon, fly, icon, slideIn } from './effects';

export interface SharedFile {
  name: string;
  size: number;
  modified: number;
}

let key = '';
const TOKEN = 'bitstream.token';
const DEVICE = 'bitstream.device';

const stored = {
  get: (name: string) => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  set: (name: string, value: string | null) => {
    try {
      if (value === null) localStorage.removeItem(name);
      else localStorage.setItem(name, value);
    } catch {
      // Private browsing may refuse: the device then asks again after a refresh.
    }
  },
};
let token = stored.get(TOKEN) ?? '';

export const hasAccess = () => !!(key || token);
export const hasToken = () => !!token;
export function setToken(value: string): void {
  token = value;
  stored.set(TOKEN, value || null);
}

/** What this device is called to the computer, kept so that it is the same after a refresh. */
export function device(): { id: string; name: string } {
  try {
    const saved = JSON.parse(stored.get(DEVICE) ?? 'null') as { id?: string; name?: string } | null;
    if (saved?.id && /^[a-f0-9]{32}$/.test(saved.id) && saved.name) return { id: saved.id, name: saved.name };
  } catch {
    // Not saved, or damaged: make a new one.
  }
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const agent = navigator.userAgent;
  const kind = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android' : /Mac/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows PC' : /Linux/.test(agent) ? 'Linux PC' : 'Device';
  const made = { id, name: `${kind} ${id.slice(0, 4).toUpperCase()}` };
  stored.set(DEVICE, JSON.stringify(made));
  return made;
}

export function api(path: string, params: Record<string, string> = {}): URL {
  const url = new URL(`api/${path}`, location.href);
  url.search = new URLSearchParams(key ? { ...params, key } : { ...params, token }).toString();
  return url;
}

/** The computer asks the server for its key. Any other device has none, and uses its token. */
export async function findKey(): Promise<{ computer: boolean; key: string }> {
  const reply = await fetch(new URL('api/wifi/key', location.href)).catch(() => null);
  const computer = !!reply?.ok;
  key = computer ? ((await reply!.json()) as { key: string }).key : '';
  return { computer, key };
}

/** Called when the computer no longer knows this device, for instance after it was restarted. */
let onLost: () => void = () => {};
export function whenLost(callback: () => void): void {
  onLost = callback;
}

let listed = '';
/** Names already seen, so that what arrives afterwards can be pointed out. */
let known: Set<string> | null = null;
const fresh = new Set<string>();

/** Redraws the list if it changed, and answers with the names that have just arrived. */
export async function refreshFiles(source: Element): Promise<string[]> {
  const status = $('status');
  const reply = await fetch(api('wifi/files')).catch(() => null);
  if (reply?.status === 403 && token && !key) {
    setToken('');
    $('shelf').hidden = true;
    onLost();
    return [];
  }
  if (!reply?.ok) {
    status.textContent =
      reply?.status === 403
        ? 'The server was restarted. Reload this page.'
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
