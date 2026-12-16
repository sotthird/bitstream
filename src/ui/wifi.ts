import type { AirdropStatus } from '../../server/airdrop';
import type { SharedFile } from '../../server/wifi';
import { qrModules } from '../core/qr';
import { loadRust } from '../core/rust';
import { $, formatSize, formatTime, keepAwake } from './common';

/** True only when this computer's own server, which has the shelf, serves the page. */
declare const __WIFI__: boolean;
declare const __LAN_ADDRESS__: string;

const status = $('status');
const input = $<HTMLInputElement>('file');
const progress = $<HTMLProgressElement>('progress');
const uploadInfo = $('uploadInfo');
const files = $<HTMLUListElement>('files');

let key = '';
let uploading = false;
const awake = keepAwake(() => uploading);

function api(path: string, params: Record<string, string> = {}): URL {
  const url = new URL(`api/wifi/${path}`, location.href);
  url.search = new URLSearchParams({ ...params, key }).toString();
  return url;
}

/** The computer asks the server; the phone gets it in the address it scanned. */
async function findKey(): Promise<{ computer: boolean }> {
  const reply = await fetch(new URL('api/wifi/key', location.href)).catch(() => null);
  if (reply?.ok) {
    key = ((await reply.json()) as { key: string }).key;
    return { computer: true };
  }
  key = new URLSearchParams(location.hash.slice(1)).get('key') ?? '';
  return { computer: false };
}

async function showCode(): Promise<void> {
  if (!__LAN_ADDRESS__) return;
  const url = new URL('wifi.html', location.href);
  url.hostname = __LAN_ADDRESS__;
  url.hash = `key=${key}`;
  await loadRust();
  const { size, dark } = qrModules(new TextEncoder().encode(url.href));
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
}

let listed = '';

async function refresh(): Promise<void> {
  const reply = await fetch(api('files')).catch(() => null);
  if (!reply?.ok) {
    status.textContent =
      reply?.status === 403
        ? 'This link has expired. Scan the code on the computer’s Wi-Fi page again.'
        : 'Cannot reach the computer. Check that both are on the same Wi-Fi and the server is running.';
    status.hidden = false;
    return;
  }
  status.hidden = true;
  $('shelf').hidden = false;
  const body = await reply.text();
  if (body === listed) return; // leave the buttons alone while nothing changes
  listed = body;
  const shared = JSON.parse(body) as SharedFile[];
  $('empty').hidden = shared.length > 0;
  files.replaceChildren(
    ...shared.map(({ name, size }) => {
      const link = document.createElement('a');
      link.className = 'button';
      link.href = api('file', { name }).href;
      link.download = name;
      link.textContent = `${name} · ${formatSize(size)}`;
      const item = document.createElement('li');
      item.append(link);
      return item;
    }),
  );
}

const airdropButton = $<HTMLButtonElement>('airdropButton');
const airdropInfo = $('airdropInfo');
let airdrop: AirdropStatus['state'] = 'off';
let asked = '';
let answered = '';

/** Shown on this computer only: the server answers nobody else. */
async function refreshAirdrop(): Promise<void> {
  const reply = await fetch(new URL(`api/airdrop/status?key=${key}`, location.href)).catch(() => null);
  if (!reply?.ok) return;
  const { state, secondsLeft, ask } = (await reply.json()) as AirdropStatus;
  airdrop = state;
  $('airdropAsk').hidden = !ask || ask.id === answered;
  // Rewritten only for a new request, so a screen reader announces it once.
  if (ask && ask.id !== asked) {
    asked = ask.id;
    const what = ask.files.map((f) => `${f.name} (${formatSize(f.size)})`).join(', ') || 'a file';
    $('airdropAskText').textContent = `${ask.sender || 'An Apple device'} wants to send ${what}.`;
  }
  airdropInfo.textContent = {
    missing: 'Not set up yet. In the project folder run: npm run build:airdrop, then sudo airdrop/install.sh',
    off: 'This computer leaves Wi-Fi for up to 3 minutes while it receives from an iPhone.',
    starting: 'Starting…',
    on: `On the iPhone, set AirDrop to Everyone, share, and pick Bitstream. Then press Accept here. ${formatTime(secondsLeft)} left.`,
    stopping: 'Reconnecting to Wi-Fi…',
    failed: 'AirDrop stopped with an error. Details: journalctl -u bitstream-airdrop',
  }[state];
  airdropButton.hidden = state === 'missing';
  airdropButton.disabled = state === 'stopping';
  airdropButton.textContent = state === 'on' || state === 'starting' ? 'Stop' : 'Receive by AirDrop';
  $('airdropCard').hidden = false;
}

async function toggleAirdrop(): Promise<void> {
  const stop = airdrop === 'on' || airdrop === 'starting';
  if (!stop && !confirm('This computer will leave Wi-Fi for up to 3 minutes. Start?')) return;
  airdropButton.disabled = true;
  const reply = await fetch(new URL(`api/airdrop/${stop ? 'stop' : 'start'}?key=${key}`, location.href), { method: 'POST' }).catch(() => null);
  if (reply?.ok) return refreshAirdrop();
  airdropInfo.textContent = 'That did not work. Run sudo airdrop/install.sh again.';
  airdropButton.disabled = false;
}

async function answer(accept: boolean): Promise<void> {
  answered = asked;
  $('airdropAsk').hidden = true;
  const query = new URLSearchParams({ id: asked, accept: accept ? '1' : '0', key });
  const reply = await fetch(new URL(`api/airdrop/answer?${query}`, location.href), { method: 'POST' }).catch(() => null);
  if (!reply?.ok) airdropInfo.textContent = 'Too late to answer. Send it again from the iPhone.';
}

$('airdropAccept').addEventListener('click', () => void answer(true));
$('airdropDecline').addEventListener('click', () => void answer(false));
airdropButton.addEventListener('click', () => void toggleAirdrop());

/** XMLHttpRequest rather than fetch: it reports how much of the upload has gone. */
function upload(file: File, label: string): Promise<boolean> {
  // iPhones sometimes hand over a photo or video with nothing in it.
  if (!file.size) {
    uploadInfo.textContent = `${file.name} came through empty, so it was not sent. Choose it again, or save it to the Files app and pick it from there.`;
    return Promise.resolve(false);
  }
  const started = performance.now();
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open('POST', api('files', { name: file.name, size: String(file.size) }));
    request.upload.onprogress = ({ loaded }) => {
      progress.value = loaded / Math.max(1, file.size);
      const seconds = (performance.now() - started) / 1000;
      uploadInfo.textContent = seconds > 1 ? `${label} · ${formatSize(Math.round(loaded / seconds))}/s` : label;
    };
    request.onloadend = () => {
      const seconds = (performance.now() - started) / 1000;
      const done = request.status === 201;
      uploadInfo.textContent = done
        ? `${file.name} added: ${formatSize(file.size)} in ${formatTime(seconds)}.`
        : request.status === 413
          ? `${file.name} is over the 2 GB limit.`
          : `${file.name} could not be added. Try again.`;
      resolve(done);
    };
    request.send(file);
  });
}

async function add(chosen: File[]): Promise<void> {
  if (uploading || !chosen.length) return;
  uploading = true;
  input.disabled = true;
  progress.hidden = false;
  awake();
  for (const [i, file] of chosen.entries()) {
    progress.value = 0;
    const label = chosen.length > 1 ? `${file.name} (${i + 1} of ${chosen.length})` : file.name;
    uploadInfo.textContent = label;
    if (!(await upload(file, label))) break;
    await refresh();
  }
  uploading = false;
  input.disabled = false;
  input.value = '';
  progress.hidden = true;
  awake();
}

input.addEventListener('change', () => void add([...(input.files ?? [])]));
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  void add([...(e.dataTransfer?.files ?? [])]);
});

async function start(): Promise<void> {
  if (!__WIFI__) {
    status.textContent = 'Wi-Fi transfer needs the server on your computer: run npm run phone.';
    return;
  }
  const { computer } = await findKey();
  if (computer) await showCode();
  else if (!key) {
    status.textContent = 'On the computer, open the Wi-Fi page at its localhost address and scan the code there.';
    return;
  }
  const again = async () => {
    if (document.visibilityState === 'visible') {
      await refresh();
      if (computer) await refreshAirdrop();
    }
    setTimeout(again, 2000);
  };
  await again();
}
void start();
