import { qrModules } from '../core/qr';
import { loadRust } from '../core/rust';
import { $, formatSize, formatTime, keepAwake } from './common';
import { blocks } from './blocks';
import { placeIcons, pressable } from './effects';
import { arrive, discard } from './morph';
import { api, findKey, refreshFiles } from './shelf';

/** True only when this computer's own server, which has the shelf, serves the page. */
declare const __WIFI__: boolean;
declare const __LAN_ADDRESS__: string;

const status = $('status');
const input = $<HTMLInputElement>('file');
const progress = $<HTMLProgressElement>('progress');
const uploadInfo = $('uploadInfo');
const files = $<HTMLUListElement>('files');

let uploading = false;
/** Set when the home page's picture is on its way to becoming the code below. */
const settle = __WIFI__ && __LAN_ADDRESS__ ? arrive() : (discard(), null);
/** Called once the page is showing everything, so that the pieces of home have somewhere to land. */
let land: (() => void) | null = null;
const awake = keepAwake(() => uploading);

async function showCode(key: string): Promise<void> {
  if (!__LAN_ADDRESS__) return;
  const url = new URL('wifi.html', location.href);
  url.hostname = __LAN_ADDRESS__;
  url.hash = `key=${key}`;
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
    request.open('POST', api('wifi/files', { name: file.name, size: String(file.size) }));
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

/** What arrives flies from the card where files are added. */
const refresh = () => refreshFiles(input.closest('.card')!);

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

async function start(): Promise<void> {
  setUpEffects();
  if (!__WIFI__) {
    status.textContent = 'Wi-Fi transfer needs the server on your computer: run npm run phone.';
    return;
  }
  const { computer, key } = await findKey();
  if (computer) {
    document.body.classList.add('computer');
    $('connect').hidden = false;
    $('dropHint').textContent = 'or drop them anywhere on this page';
    await showCode(key);
  } else if (!key) {
    status.textContent = 'On the computer, open the Wi-Fi page at its localhost address and scan the code there.';
    return;
  }
  const again = async () => {
    if (document.visibilityState === 'visible') {
      await refresh();
      land?.();
      land = null;
    }
    setTimeout(again, 2000);
  };
  await again();
}
void start();
