import { MAX_TOTAL_LEN } from '../core/packet';
import type { Matrix } from './encode.worker';
import { createSender } from '../core/session';
import { $, formatSize, formatTime, keepAwake } from './common';

const canvas = $<HTMLCanvasElement>('canvas');
const stage = $('stage');
const info = $('info');
const block = $<HTMLSelectElement>('block');
const fps = $<HTMLInputElement>('fps');
const pause = $<HTMLButtonElement>('pause');
const count = $<HTMLSelectElement>('count');
const drop = $('drop');
const toggle = $<HTMLButtonElement>('toggle');
const linkHint = $('linkHint');
declare const __LAN_ADDRESS__: string;

/** The Receive page, at an address the phone can reach. */
function receiveUrl(): URL | null {
  const url = new URL('receive.html', location.href);
  if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    if (!__LAN_ADDRESS__) return null;
    url.hostname = __LAN_ADDRESS__;
  }
  return url;
}
const link = receiveUrl();

type Sender = Awaited<ReturnType<typeof createSender>>;
let file: File | null = null;
let sender: Sender | null = null;
let seq = 0;
let paused = false;
/** False while the screen shows the link to the Receive page. */
let sending = false;
/** When the next code is due to change. */
let due = 0;
let generation = 0;

/** Codes being drawn or waiting to be shown, oldest first. */
let queue: { id: number; matrix?: Matrix }[] = [];
let nextId = 0;
const encoders = Array.from({ length: Math.min(4, Math.max(2, navigator.hardwareConcurrency - 1)) }, () => {
  const worker = new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }: MessageEvent<{ id: number; matrix: Matrix }>) => {
    const entry = queue.find((e) => e.id === data.id);
    if (entry) entry.matrix = data.matrix;
    else if (data.id === linkId) paint([(linkMatrix = data.matrix)]);
  };
  return worker;
});
let linkId = -1;
let linkMatrix: Matrix | null = null;
/** The file codes on screen, and which of them changes next. */
let shown: Matrix[] = [];
let slot = 0;

function encode(bytes: Uint8Array): number {
  const id = nextId++;
  encoders[id % encoders.length]!.postMessage({ id, bytes }, [bytes.buffer]);
  return id;
}

/** Starts over with an even packet number, so even ones stay on the left. */
function restart(): void {
  seq += seq % 2;
  queue = [];
  shown = [];
  slot = 0;
  refill();
}

/** Keep two frames' worth of codes ready. */
function refill(): void {
  while (sender && queue.length < Number(count.value) * 3) queue.push({ id: encode(sender.packet(seq++)) });
}

const awake = keepAwake(() => sending && sender !== null && !paused);

async function load(): Promise<void> {
  if (!file) return;
  const mine = ++generation;
  sender = null;
  queue = [];
  info.textContent = 'Preparing…';
  try {
    if (file.size > MAX_TOTAL_LEN) throw new Error(`Files over ${formatSize(MAX_TOTAL_LEN)} are not supported`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const next = await createSender(file.name, file.type, bytes, Number(block.value));
    if (next.packedLength > MAX_TOTAL_LEN) throw new Error('File is too large');
    if (mine !== generation) return; // a newer choice won
    sender = next;
    seq = 0;
    restart();
    toggle.hidden = false;
    $('controls').hidden = false;
    describe();
    awake();
  } catch (error) {
    info.textContent = (error as Error).message;
    toggle.hidden = true;
    $('controls').hidden = true;
    show(false);
  }
}

function describe(): void {
  if (!file || !sender) return;
  // Allow for about one code in four being missed.
  const seconds = (sender.blocks * 1.35) / (Number(fps.value) * Number(count.value));
  info.textContent =
    `${file.name}: ${formatSize(file.size)}, ${formatSize(sender.packedLength)} to send. ` +
    `Roughly ${formatTime(seconds)} if the phone keeps up.`;
}

function show(transfer: boolean): void {
  sending = transfer;
  linkHint.hidden = transfer;
  toggle.textContent = transfer ? 'Show phone link' : 'Start sending';
  stage.hidden = !transfer && !link;
  if (!transfer) drawLink();
  awake();
}

function drawLink(): void {
  if (sending || !link) return;
  if (linkMatrix) paint([linkMatrix]);
  else if (linkId < 0) linkId = encode(new TextEncoder().encode(link.href));
}

/** Draws the codes side by side, each with its own white margin. */
function paint(codes: Matrix[]): void {
  if (sending !== (codes[0] !== linkMatrix)) return;
  const quiet = 4;
  const cell = codes[0]!.size + quiet * 2;
  const ratio = window.devicePixelRatio || 1;
  // Whole device pixels per module keep the edges sharp.
  const scale = Math.max(
    1,
    Math.floor(Math.min(stage.clientHeight / cell, stage.clientWidth / (cell * codes.length)) * ratio),
  );
  const width = cell * codes.length * scale;
  const height = cell * scale;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  canvas.style.width = `${width / ratio}px`;
  canvas.style.height = `${height / ratio}px`;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#000';
  codes.forEach(({ size, cells }, n) => {
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i]) continue;
      const x = n * cell + quiet + (i % size);
      const y = quiet + Math.floor(i / size);
      context.fillRect(x * scale, y * scale, scale, scale);
    }
  });
}

function tick(now: number): void {
  const codes = Number(count.value);
  // Each code changes fps times a second; with two they take turns, half an interval apart.
  const interval = 1000 / (Number(fps.value) * codes);
  // Half a display frame of slack, so the rate does not round down.
  if (sending && !paused && sender && now >= due - 8) {
    // A full screen at first, then one code at a time.
    const needed = shown.length < codes ? codes : 1;
    const next = queue.slice(0, needed);
    if (next.length === needed && next.every((e) => e.matrix)) {
      due = Math.max(due + interval, now);
      if (needed === codes) shown = next.map((e) => e.matrix!);
      else {
        shown[slot] = next[0]!.matrix!;
        slot = (slot + 1) % codes;
      }
      paint(shown);
      queue.splice(0, needed);
      refill();
    }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

function choose(chosen: File | undefined): void {
  if (!chosen) return;
  file = chosen;
  void load();
}

$<HTMLInputElement>('file').addEventListener('change', (e) => choose((e.target as HTMLInputElement).files?.[0]));
drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('over');
});
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  choose(e.dataTransfer?.files[0]);
});
block.addEventListener('change', () => void load());
count.addEventListener('change', () => {
  restart();
  describe();
});
fps.addEventListener('input', () => {
  $('fpsValue').textContent = fps.value;
  describe();
});
pause.addEventListener('click', () => {
  paused = !paused;
  pause.textContent = paused ? 'Resume' : 'Pause';
  awake();
});
$('full').addEventListener('click', () => void stage.requestFullscreen());
toggle.addEventListener('click', () => show(!sending));
window.addEventListener('resize', drawLink);
document.addEventListener('fullscreenchange', drawLink);

if (link) {
  $<HTMLAnchorElement>('link').href = $('link').textContent = link.href;
} else {
  linkHint.textContent = 'No network address for the phone: open this page by your computer’s network address instead of localhost.';
}
show(false);
