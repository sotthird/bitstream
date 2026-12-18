import { qrModules } from '../core/qr';
import { loadRust } from '../core/rust';
import { $, formatSize, formatTime, keepAwake } from './common';
import { blocks } from './blocks';
import { icon, placeIcons, pop, pressable, slideIn } from './effects';
import { arrive, discard } from './morph';
import { api, device, findKey, hasAccess, hasToken, refreshFiles, setAway, setToken, whenLost } from './shelf';

/** True only when this computer's own server, which has the shelf, serves the page. */
declare const __WIFI__: boolean;
declare const __LAN_ADDRESS__: string;

const status = $('status');
const input = $<HTMLInputElement>('file');
const progress = $<HTMLProgressElement>('progress');
const uploadInfo = $('uploadInfo');
const files = $<HTMLUListElement>('files');

let uploading = false;
/** Set by the Cancel button, until the next send. */
let cancelled = false;
const requests = new Set<XMLHttpRequest>();
const cancelButton = $<HTMLButtonElement>('cancel');
/** Set when the home page's picture is on its way to becoming the code below. */
const settle = __WIFI__ && __LAN_ADDRESS__ ? arrive() : (discard(), null);
/** Called once the page is showing everything, so that the pieces of home have somewhere to land. */
let land: (() => void) | null = null;
const awake = keepAwake(() => uploading);

async function showCode(): Promise<void> {
  if (!__LAN_ADDRESS__) return;
  const url = new URL('wifi.html', location.href);
  url.hostname = __LAN_ADDRESS__;
  await loadRust();
  const { size, cells, dark } = qrModules(new TextEncoder().encode(url.href));
  const canvas = $<HTMLCanvasElement>('code');
  const scale = 6;
  canvas.width = canvas.height = (size + 8) * scale;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) if (dark(y, x)) context.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
  }
  $<HTMLAnchorElement>('link').href = $('link').textContent = url.href;
  $('phoneCard').hidden = false;
  land = () => settle?.({ size, cells: cells as unknown as Uint8Array }, canvas);
}

/** Why a file was not added, in words for the person; null when it was. */
type Failure = string | null;

/** XMLHttpRequest rather than fetch: it reports how much of the upload has gone. */
function upload(file: File, offer: string, onProgress: (sent: number) => void): Promise<Failure> {
  // iPhones sometimes hand over a photo or video with nothing in it.
  if (!file.size) return Promise.resolve('came through empty. Choose it again, or save it to the Files app and pick it from there');
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open('POST', api('wifi/files', { name: file.name, size: String(file.size), ...(offer ? { offer } : {}) }));
    request.upload.onprogress = ({ loaded }) => onProgress(loaded);
    request.onloadend = () => {
      requests.delete(request);
      resolve(request.status === 201 ? null : request.status === 413 ? 'is over the 2 GB limit' : 'could not be added');
    };
    requests.add(request);
    request.send(file);
  });
}

/** What arrives flies from the card where files are added. */
let listing: Promise<unknown> = Promise.resolve();
const refresh = (): Promise<unknown> => (listing = listing.then(() => refreshFiles(input.closest('.card')!)));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A connected device says what it wants to send, and the person at the computer decides. */
async function offer(chosen: File[]): Promise<string | null> {
  const made = await fetch(api('wifi/offers'), {
    method: 'POST',
    body: JSON.stringify({ files: chosen.filter((f) => f.size).map((f) => ({ name: f.name, size: f.size })) }),
  }).catch(() => null);
  if (!made?.ok) {
    uploadInfo.textContent = made?.status === 403 ? 'The computer no longer knows this device. Connect again.' : 'Could not ask the computer.';
    return null;
  }
  const { id } = (await made.json()) as { id: string };
  uploadInfo.textContent = 'Waiting for the computer to accept…';
  for (let waited = 0; waited < 125 && !cancelled; waited++) {
    const reply = await fetch(api('wifi/offers', { id })).catch(() => null);
    const { state } = reply?.ok ? ((await reply.json()) as { state: string }) : { state: 'pending' };
    if (state === 'approved') return id;
    if (state === 'declined') {
      uploadInfo.textContent = 'The computer declined.';
      return null;
    }
    await sleep(1000);
  }
  uploadInfo.textContent = cancelled ? 'Cancelled.' : 'No answer from the computer.';
  return null;
}

/** How many files go at the same time. They share one connection, so there is no wait between them. */
const AT_ONCE = 3;

async function add(chosen: File[]): Promise<void> {
  if (uploading || !chosen.length) return;
  uploading = true;
  cancelled = false;
  cancelButton.hidden = false;
  input.disabled = true;
  progress.value = 0;
  progress.hidden = false;
  uploadInfo.textContent = chosen.length > 1 ? `Sending ${chosen.length} files…` : `Sending ${chosen[0]!.name}…`;
  awake();
  // This computer sends as it likes; another device has to be accepted first.
  const accepted = hasToken() ? await offer(chosen) : '';
  if (accepted !== null && !cancelled) await send(chosen, accepted);
  uploading = false;
  cancelButton.hidden = true;
  input.disabled = false;
  input.value = '';
  progress.hidden = true;
  awake();
}

/** Sends the files a few at a time, showing one bar and one line for all of them. */
async function send(chosen: File[], accepted: string): Promise<void> {
  const total = chosen.reduce((sum, f) => sum + f.size, 0);
  const sent = chosen.map(() => 0);
  const failed: string[] = [];
  let added = 0;
  const started = performance.now();
  const report = () => {
    const bytes = sent.reduce((sum, n) => sum + n, 0);
    progress.value = bytes / Math.max(1, total);
    const seconds = (performance.now() - started) / 1000;
    const speed = seconds > 1 ? ` · ${formatSize(Math.round(bytes / seconds))}/s` : '';
    uploadInfo.textContent = chosen.length > 1 ? `${added} of ${chosen.length} added${speed}` : `${chosen[0]!.name}${speed}`;
  };
  let next = 0;
  const worker = async () => {
    while (next < chosen.length && !cancelled) {
      const i = next++;
      const file = chosen[i]!;
      const failure = await upload(file, accepted, (n) => {
        sent[i] = n;
        report();
      });
      if (failure) failed.push(`${file.name} ${failure}`);
      else {
        sent[i] = file.size;
        added++;
        report();
        // Each shows in the list as soon as it is there, without waiting for the rest.
        void refresh();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, chosen.length) }, worker));
  await refresh();
  const seconds = (performance.now() - started) / 1000;
  const bytes = chosen.reduce((sum, f, i) => sum + (sent[i] === f.size ? f.size : 0), 0);
  const how = `${formatSize(bytes)} in ${formatTime(seconds)}`;
  if (cancelled) return void (uploadInfo.textContent = added ? `Cancelled. ${added} added before that.` : 'Cancelled.');
  uploadInfo.textContent = failed.length
    ? `${added ? `${added} added (${how}). ` : ''}Not added: ${failed.join('; ')}.`
    : chosen.length > 1
      ? `${added} files added: ${how}.`
      : `${chosen[0]!.name} added: ${how}.`;
}

cancelButton.addEventListener('click', () => {
  cancelled = true;
  requests.forEach((request) => request.abort());
});
input.addEventListener('change', () => void add([...(input.files ?? [])]));
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  void add([...(e.dataTransfer?.files ?? [])]);
});

function setUpEffects(): void {
  placeIcons();
  pressable();
  blocks(progress, 30, 3);
  // The drop zone lifts while a file is held over the page.
  const dragging = (on: boolean) => document.body.classList.toggle('dragging', on);
  document.addEventListener('dragover', () => dragging(true));
  document.addEventListener('dragleave', (e) => e.relatedTarget || dragging(false));
  document.addEventListener('drop', () => dragging(false));
}

const identity = device();

/** Shows a line of what is going on, in the place the page keeps them. */
function say(text: string): void {
  status.textContent = text;
  status.hidden = !text;
}

/** This device asks the computer to let it in, and waits for the person there to answer. */
async function connect(): Promise<boolean> {
  const asked = await fetch('api/wifi/connect', { method: 'POST', body: JSON.stringify(identity) }).catch(() => null);
  if (asked?.status === 429) return say('Other devices are waiting for this computer to answer. Try again in a moment.'), false;
  if (!asked?.ok) return say('Cannot reach the computer. Check that both are on the same Wi-Fi.'), false;
  say(`Waiting for the computer to accept ${identity.name}…`);
  for (let waited = 0; waited < 125; waited++) {
    const reply = await fetch(`api/wifi/connect?id=${identity.id}`).catch(() => null);
    const found = reply?.ok ? ((await reply.json()) as { state: string; token?: string }) : null;
    if (found?.state === 'approved') {
      setToken(found.token ?? '');
      say('');
      return true;
    }
    if (found?.state === 'declined') return say('The computer said no.'), false;
    // Gone from the computer's list: it was restarted or took too long.
    if (reply?.status === 404) break;
    await sleep(1000);
  }
  say('No answer from the computer. Try again.');
  return false;
}

interface Found { id: string; name: string; address?: string; port?: number; here?: boolean }

/** Lists the Bitstreams on the network. Choosing another computer goes to its page and asks it. */
function watchNodes(computer: boolean, run: () => void): void {
  const card = $('nodesCard');
  const list = $('nodes');
  let shown = '';
  const draw = (nodes: Found[]) => {
    const rows = nodes.map((node) => {
      const item = document.createElement('li');
      const row = document.createElement('div');
      row.className = 'node';
      const name = document.createElement('span');
      const strong = document.createElement('strong');
      strong.textContent = node.name;
      const detail = document.createElement('small');
      detail.textContent = node.here ? 'The computer you opened' : (node.address ?? '');
      name.append(strong, detail);
      const button = document.createElement('button');
      button.type = 'button';
      const connected = !!node.here && hasToken();
      button.textContent = connected ? 'Connected' : 'Connect';
      button.disabled = connected;
      button.addEventListener('click', async () => {
        if (!node.here) return void (location.href = `${location.protocol}//${node.address}:${node.port}/wifi.html#connect`);
        button.disabled = true;
        if (await connect()) {
          shown = '';
          run();
        }
        button.disabled = false;
      });
      row.append(name, button);
      item.append(row);
      return item;
    });
    list.replaceChildren(...rows);
    slideIn(rows);
  };
  const tick = async () => {
    if (document.visibilityState === 'visible') {
      const reply = await fetch('api/wifi/nodes').catch(() => null);
      if (reply?.ok) {
        const { self, others } = (await reply.json()) as { self: { id: string; name: string }; others: Found[] };
        const nodes = computer ? others : [{ ...self, here: true }, ...others];
        // Shown again only when something changed, so a press is not lost to a redraw.
        const signature = JSON.stringify([nodes, hasToken()]);
        if (signature !== shown) {
          shown = signature;
          card.hidden = computer && !others.length;
          $('nodesHint').textContent = computer ? 'Other computers running Bitstream. Open one to send to it.' : others.length ? 'Choose one to connect to. Its computer will ask to accept you.' : 'Choose it to connect. Its computer will ask to accept you.';
          draw(nodes);
        }
      }
    }
    setTimeout(tick, 3000);
  };
  void tick();
}

interface Asks {
  connects: { id: string; name: string; address: string }[];
  offers: { id: string; name: string; address: string; files: { name: string; size: number }[] }[];
}

/** Says that someone is waiting, to a person who is looking at something else. */
function announce(words: string): void {
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const note = new Notification('Bitstream is asking', { body: words, tag: 'bitstream-ask' });
    note.onclick = () => (window.focus(), note.close());
  } catch {
    // Some browsers allow these from a service worker only; the tab's title still changes.
  }
}

/** A tick box with its words, for the card that asks about a new device. */
function choice(words: string): [HTMLLabelElement, HTMLInputElement] {
  const label = document.createElement('label');
  label.className = 'check';
  const box = document.createElement('input');
  box.type = 'checkbox';
  label.append(box, words);
  return [label, box];
}

function askCard(kind: 'connect' | 'offer', id: string, words: string, lines: string[], answered: () => void): HTMLElement {
  const card = document.createElement('div');
  card.className = 'ask';
  card.setAttribute('role', 'alert');
  const text = document.createElement('p');
  text.textContent = words;
  const files = document.createElement('ul');
  files.replaceChildren(...lines.map((line) => Object.assign(document.createElement('li'), { textContent: line })));
  const [trustRow, trust] = choice('Trust this device, also after a restart');
  const [alwaysRow, always] = choice('Also take its files without asking');
  always.disabled = true;
  trust.addEventListener('change', () => {
    always.disabled = !trust.checked;
    if (!trust.checked) always.checked = false;
  });
  const bar = document.createElement('div');
  bar.className = 'toolbar';
  const buttons = [['Accept', '1', 'accept'], ['Decline', '0', 'decline']] as const;
  bar.append(
    ...buttons.map(([label, accept, symbol]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = accept === '1' ? 'primary big' : 'big';
      button.append(icon(symbol), label);
      button.addEventListener('click', async () => {
        card.querySelectorAll('button').forEach((b) => (b.disabled = true));
        const kept = { trust: trust.checked ? '1' : '0', always: always.checked ? '1' : '0' };
        await fetch(api('wifi/answer', { kind, id, accept, ...(kind === 'connect' ? kept : {}) }), { method: 'POST' }).catch(() => null);
        answered();
      });
      return button;
    }),
  );
  card.append(text, ...(lines.length ? [files] : []), ...(kind === 'connect' ? [trustRow, alwaysRow] : []), bar);
  return card;
}

/** The devices that stay connected, each with a way to forget it. */
async function showTrusted(): Promise<void> {
  const reply = await fetch(api('wifi/trusted')).catch(() => null);
  if (!reply?.ok) return;
  const trusted = (await reply.json()) as { id: string; name: string; always: boolean }[];
  $('trustedCard').hidden = !trusted.length;
  $('trusted').replaceChildren(
    ...trusted.map(({ id, name, always }) => {
      const item = document.createElement('li');
      const row = document.createElement('div');
      row.className = 'node';
      const label = document.createElement('span');
      const strong = Object.assign(document.createElement('strong'), { textContent: name });
      const detail = Object.assign(document.createElement('small'), { textContent: always ? 'Files taken without asking' : 'Files asked about' });
      label.append(strong, detail);
      const forget = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Remove' });
      forget.addEventListener('click', async () => {
        await fetch(api('wifi/revoke', { id }), { method: 'POST' }).catch(() => null);
        await showTrusted();
      });
      row.append(label, forget);
      item.append(row);
      return item;
    }),
  );
}

/** On the computer: what other devices ask for is put to the person here, to accept or not. */
function watchAsks(): void {
  const box = $('asks');
  const title = document.title;
  const notify = $<HTMLButtonElement>('notify');
  notify.hidden = !('Notification' in window) || Notification.permission !== 'default';
  notify.addEventListener('click', () => void Notification.requestPermission().then(() => (notify.hidden = true)));
  /** Cards by what they ask, so that a new request does not clear the ticks on another. */
  const cards = new Map<string, HTMLElement>();
  let checking = false;
  const check = async () => {
    if (checking) return;
    checking = true;
    const reply = await fetch(api('wifi/requests')).catch(() => null);
    checking = false;
    if (!reply?.ok) return;
    const asks = (await reply.json()) as Asks;
    const wanted = new Map<string, () => HTMLElement>();
    const answered = () => void check();
    for (const c of asks.connects) {
      wanted.set(c.id, () => {
        const words = `${c.name} (${c.address}) wants to connect.`;
        announce(words);
        return askCard('connect', c.id, words, [], () => (answered(), setTimeout(() => void showTrusted(), 500)));
      });
    }
    for (const o of asks.offers) {
      wanted.set(o.id, () => {
        const names = o.files.slice(0, 4).map((f) => f.name);
        if (o.files.length > 4) names.push(`and ${o.files.length - 4} more`);
        const words = `${o.name} (${o.address}) wants to send ${formatSize(o.files.reduce((sum, f) => sum + f.size, 0))}:`;
        announce(words);
        return askCard('offer', o.id, words, names, answered);
      });
    }
    for (const [id, card] of cards) if (!wanted.has(id)) (cards.delete(id), card.remove());
    for (const [id, make] of wanted) {
      if (cards.has(id)) continue;
      const card = make();
      cards.set(id, card);
      box.append(card);
      box.hidden = false;
      pop(card);
    }
    box.hidden = !cards.size;
    document.title = cards.size ? 'Accept? · Bitstream' : title;
  };
  // Kept going while the tab is hidden: a phone is waiting for the answer.
  new Worker(new URL('./tick.worker.ts', import.meta.url), { type: 'module' }).onmessage = () => void check();
  void check();
  void showTrusted();
}

/** On a phone: says why the computer has gone quiet while it receives by AirDrop. */
function watchAway(): void {
  const banner = $('away');
  let until = 0;
  const tick = async () => {
    // Out of reach is expected while it is away, and the countdown goes on by itself.
    const reply = await fetch('api/away').catch(() => null);
    if (reply?.ok) {
      const { seconds } = (await reply.json()) as { seconds: number };
      until = seconds ? performance.now() + seconds * 1000 : 0;
    }
    const left = Math.ceil((until - performance.now()) / 1000);
    banner.hidden = left <= 0;
    setAway(left > 0);
    if (left > 0) {
      $('status').hidden = true;
      banner.textContent = `The computer is receiving by AirDrop and is off Wi-Fi. Back within ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}.`;
    }
    setTimeout(tick, 1500);
  };
  void tick();
}

let running = false;
/** The shared files, kept up to date for as long as the page is open. */
async function run(): Promise<void> {
  // The loop below keeps going for good; a device that has just been let in only needs a look now.
  if (running) return void (await refresh());
  running = true;
  const again = async () => {
    // A device that has not been let in has nothing to ask for yet.
    if (document.visibilityState === 'visible' && hasAccess()) {
      await refresh();
      land?.();
      land = null;
    }
    setTimeout(again, 2000);
  };
  await again();
}

async function start(): Promise<void> {
  setUpEffects();
  if (!__WIFI__) {
    status.textContent = 'Wi-Fi transfer needs the server on your computer: run npm run phone.';
    return;
  }
  const { computer } = await findKey();
  if (computer) {
    document.body.classList.add('computer');
    $('connect').hidden = false;
    $('dropHint').textContent = 'or drop them anywhere on this page';
    await showCode();
    watchAsks();
  } else {
    // Only a computer has the pieces of the home page to land on.
    discard();
    watchAway();
    whenLost(() => {
      say('The computer no longer knows this device. Choose it below to connect again.');
    });
  }
  watchNodes(computer, () => void run());
  if (hasAccess()) return void (await run());
  say('Choose a computer below to connect.');
  // Coming from another computer's list, which has already chosen.
  if (location.hash === '#connect' && (await connect())) await run();
}
void start();
