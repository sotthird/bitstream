import { NOTE_TYPE } from '../core/note';
import { MAX_TOTAL_LEN } from '../core/packet';
import type { Matrix } from './encode.worker';
import { createSender } from '../core/session';
import { autoSettings, type Settings } from '../core/settings';
import { $, formatSize, formatTime, keepAwake, remember } from './common';
import { shrink } from './shrink';
import { arrive } from './morph';
import { enter, placeIcons, pressable } from './effects';

const canvas = $<HTMLCanvasElement>('canvas');
const stage = $('stage');
const info = $('info');
const block = $<HTMLSelectElement>('block');
const fps = $<HTMLInputElement>('fps');
const pause = $<HTMLButtonElement>('pause');
const count = $<HTMLSelectElement>('count');
const toggle = $<HTMLButtonElement>('toggle');
const linkHint = $('linkHint');
const text = $<HTMLTextAreaElement>('text');
const auto = $<HTMLInputElement>('auto');
const original = $<HTMLInputElement>('original');
pressable();
placeIcons();
remember(auto, 'auto');
remember(original, 'original');
remember(count, 'count');
remember(block, 'block');
remember(fps, 'fps');
$('fpsValue').textContent = fps.value;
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
/** Set when the home page's picture is on its way to becoming the link's code. */
let settle = link ? arrive() : null;
if (!link) {
  document.getElementById('morph-layer')?.remove();
  document.documentElement.classList.remove('arriving');
}

type Sender = Awaited<ReturnType<typeof createSender>>;
let file: File | null = null;
/** A file just chosen is sent without being asked; a change of settings is not a new choice. */
let startWhenReady = false;
/** The smaller copy of the chosen file, made once; null if there is none worth sending. */
let smaller: Promise<File | null> | null = null;
/** Bytes in what is being sent: the chosen file or its smaller copy. */
let sendingSize = 0;
let sender: Sender | null = null;
let seq = 0;
let paused = false;
/** False while the screen shows the link to the Receive page. */
let sending = false;
/** When the next code is due to change. */
let due = 0;
let generation = 0;
/** The automatic choice for the current file. */
let chosenSettings: Settings | null = null;

/** Codes per frame and frame rate in use: automatic, or as set by hand. */
function current(): { count: number; fps: number } {
  if (auto.checked && chosenSettings) return chosenSettings;
  return { count: Number(count.value), fps: Number(fps.value) };
}

/** One code that holds the whole file can simply stay on screen. */
function still(): boolean {
  return sender !== null && sender.blocks === 1 && current().count === 1;
}

/** Redraws after the screen changed under a code that may not change again by itself. */
function repaint(): void {
  if (sending && shown.length) paint(shown);
  else drawLink();
}

/** Codes being drawn or waiting to be shown, oldest first. */
let queue: { id: number; matrix?: Matrix }[] = [];
let nextId = 0;
const encoders = Array.from({ length: Math.min(4, Math.max(2, navigator.hardwareConcurrency - 1)) }, () => {
  const worker = new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }: MessageEvent<{ id: number; matrix: Matrix }>) => {
    const entry = queue.find((e) => e.id === data.id);
    if (entry) entry.matrix = data.matrix;
    else if (data.id === linkId) {
      paint([(linkMatrix = data.matrix)]);
      settle?.(linkMatrix, canvas);
      settle = null;
    }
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
  while (sender && queue.length < current().count * 3) queue.push({ id: encode(sender.packet(seq++)) });
}

const awake = keepAwake(() => sending && sender !== null && !paused);

async function load(): Promise<void> {
  if (!file) return;
  const mine = ++generation;
  sender = null;
  queue = [];
  $('drop').closest('main')!.querySelector<HTMLElement>('.go-card')!.hidden = false;
  info.textContent = 'Preparing…';
  toggle.disabled = true;
  try {
    const chosen = file;
    if (chosen.size > MAX_TOTAL_LEN) throw new Error(`Files over ${formatSize(MAX_TOTAL_LEN)} are not supported`);
    // Images are made smaller unless the setting says otherwise.
    const copy = original.checked ? null : await (smaller ??= shrink(chosen));
    const payload = copy ?? chosen;
    const bytes = new Uint8Array(await payload.arrayBuffer());
    const size = auto.checked ? (length: number) => autoSettings(length).block : Number(block.value);
    const next = await createSender(payload.name, payload.type, bytes, size);
    if (next.packedLength > MAX_TOTAL_LEN) throw new Error('File is too large');
    if (mine !== generation) return; // a newer choice won
    sender = next;
    sendingSize = payload.size;
    seq = 0;
    restart();
    toggle.disabled = false;
    describe();
    enter($('info'));
    if (startWhenReady && !sending) show(true);
    startWhenReady = false;
    awake();
  } catch (error) {
    info.textContent = (error as Error).message;
    show(false);
  }
}

function describe(): void {
  if (!file || !sender) return;
  const what = file.type === NOTE_TYPE ? 'Your text' : file.name;
  // Allow for about one code in four being missed.
  const { count: codes, fps: rate } = current();
  const seconds = (sender.blocks * 1.35) / (rate * codes);
  info.textContent =
    `${what} is ready (${formatSize(sendingSize)}). ` +
    (still() ? 'It fits in a single code.' : `It should take about ${formatTime(seconds)}.`);
  $('holdHint').textContent = still()
    ? 'On your iPhone, tap Start camera and point it at the code.'
    : codes === 2
      ? 'On your iPhone, tap Start camera and hold it sideways. The codes flicker quickly.'
      : 'On your iPhone, tap Start camera. The code changes quickly.';
}

function show(transfer: boolean): void {
  sending = transfer;
  // The layout changes with this, so it comes before drawing to the new size.
  document.body.classList.toggle('sending', transfer);
  toggle.textContent = transfer ? 'Stop sending' : 'Start sending';
  toggle.classList.toggle('primary', !transfer);
  stage.hidden = !transfer && !link;
  pause.hidden = $('full').hidden = !transfer;
  repaint();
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
  const fit = Math.min(stage.clientHeight / cell, stage.clientWidth / (cell * codes.length)) * ratio;
  // Whole device pixels per module look cleanest, but when rounding down would lose a
  // quarter or more of the size, modules a pixel uneven read far better than small ones.
  const whole = Math.max(1, Math.floor(fit));
  const scale = fit / whole >= 1.25 ? fit : whole;
  /** Module number to canvas pixel; edges always land on whole pixels, so stay sharp. */
  const at = (module: number) => Math.round(module * scale);
  const width = at(cell * codes.length);
  const height = at(cell);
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
      context.fillRect(at(x), at(y), at(x + 1) - at(x), at(y + 1) - at(y));
    }
  });
}

function tick(now: number): void {
  const { count: codes, fps: rate } = current();
  // Each code changes fps times a second; with two they take turns, half an interval apart.
  const interval = 1000 / (rate * codes);
  // Half a display frame of slack, so the rate does not round down.
  if (sending && !paused && sender && now >= due - 8 && !(still() && shown.length)) {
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
  smaller = null;
  startWhenReady = true;
  void load();
}

function sendText(): void {
  if (text.value) choose(new File([text.value], 'note.txt', { type: NOTE_TYPE }));
}
$('sendText').addEventListener('click', sendText);
text.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) sendText();
});
// Pasting anywhere else on the page sends what is on the clipboard.
document.addEventListener('paste', (e) => {
  if (e.target === text) return;
  const pasted = e.clipboardData?.files[0];
  if (pasted) return choose(pasted);
  const words = e.clipboardData?.getData('text/plain');
  if (words) {
    text.value = words;
    sendText();
  }
});
$<HTMLInputElement>('file').addEventListener('change', (e) => choose((e.target as HTMLInputElement).files?.[0]));
// A file can be dropped anywhere on the page, also while another is being sent.
document.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  document.body.classList.add('dragging');
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.body.classList.remove('dragging');
});
document.addEventListener('drop', (e) => {
  document.body.classList.remove('dragging');
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  choose(e.dataTransfer.files[0]);
});
block.addEventListener('change', () => void load());
original.addEventListener('change', () => void load());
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
// The buttons are out of sight in full screen: a click or Esc brings them back.
stage.addEventListener('click', () => {
  if (document.fullscreenElement) void document.exitFullscreen();
});
window.addEventListener('resize', repaint);
document.addEventListener('fullscreenchange', repaint);
auto.addEventListener('change', () => {
  $('manual').hidden = auto.checked;
  void load();
});
$('manual').hidden = auto.checked;

if (!link) {
  linkHint.textContent = 'No network address for the phone: open this page by your computer’s network address instead of localhost.';
}
show(false);
