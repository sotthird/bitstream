import { $, formatSize, formatTime, keepAwake, remember } from './common';
import { NOTE_TYPE, noteLink } from '../core/note';
import type { ScanReply } from './scan.worker';
import { Receiver } from '../core/session';
import { loadRust } from '../core/rust';
import type { ReceivedFile } from '../core/container';
import { blocks, percentage } from './blocks';
import { drawIn, pop, pressable, whenShown } from './effects';

declare const __SAVE_STATS__: boolean;

const video = $<HTMLVideoElement>('video');
const status = $('status');
const progress = $<HTMLProgressElement>('progress');
const startButton = $<HTMLButtonElement>('start');
const saveButton = $<HTMLButtonElement>('save');
const againButton = $<HTMLButtonElement>('again');
const canvas = document.createElement('canvas');
const details = $('details');
const camera = $<HTMLSelectElement>('camera');
const note = $('note');
const noteText = $('noteText');
const copyButton = $<HTMLButtonElement>('copy');
const prompt = $<HTMLDialogElement>('prompt');
const openLink = $<HTMLAnchorElement>('open');
remember(camera, 'camera');
percentage(progress, $('percent'));
blocks(progress, 20, 6);
pressable();
whenShown($('done'), () => {
  const svg = document.querySelector<SVGElement>('#done svg')!;
  pop(svg);
  drawIn(svg);
});

/** One scanner per spare core, so frames are read in parallel. */
const SCANNERS = Math.min(3, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));

let stream: MediaStream | null = null;
let workers: Worker[] = [];
let idle: Worker[] = [];
const receiver = new Receiver();
let received: ReceivedFile | null = null;
let startedAt = 0;
let startedProgress = 0;
/** Counts since the first packet, for the measurements line. */
let tally = newTally();

function newTally() {
  return { since: performance.now(), from: receiver.progress, frames: 0, skipped: 0, scans: 0, rescued: 0, scanMs: 0, codes: [0, 0, 0] };
}

/** "59 fps camera at 1920×1080 · ..." */
function measurements(): string {
  const seconds = (performance.now() - tally.since) / 1000;
  if (seconds < 1 || !tally.scans) return '';
  const { stats } = receiver;
  const percent = (part: number) => `${Math.round(part * 100)}%`;
  const [none, one, two] = tally.codes;
  const sides = two ? ` (left ${percent(stats.caughtOn(0))}, right ${percent(stats.caughtOn(1))})` : '';
  return [
    `Camera ${Math.round(tally.frames / seconds)} fps at ${canvas.width}×${canvas.height}`,
    `${Math.round(tally.scans / seconds)} scans/s`,
    `${percent(tally.skipped / Math.max(1, tally.frames))} of frames skipped`,
    `codes caught ${percent(stats.caught)}${sides}`,
    `${tally.rescued} read on the second try`,
    `${stats.readsPerCode.toFixed(1)} reads per code`,
    `scans with 0/1/2 codes ${percent(none! / tally.scans)}/${percent(one! / tally.scans)}/${percent(two! / tally.scans)}`,
  ].join(' · ');
}

const awake = keepAwake(() => stream !== null);

/** Shows which codes the camera is reading, so that aiming is not guesswork. */
function outline(codes: { x: number; y: number }[][]): void {
  const svg = $('outline');
  // The same box and fit as the picture underneath.
  svg.setAttribute('viewBox', `0 0 ${canvas.width} ${canvas.height}`);
  svg.replaceChildren(
    ...codes.map((corners) => {
      const shape = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      shape.setAttribute('points', corners.map(({ x, y }) => `${x},${y}`).join(' '));
      return shape;
    }),
  );
}

/** What would help, if the transfer is going badly; null if it is not. */
function advice(): string | null {
  // Only a large file shows two codes, and both fit far better with the phone sideways.
  if (receiver.blockSize >= 1600 && canvas.height > canvas.width) return 'Turn your phone sideways to catch both codes.';
  const slow = performance.now() - tally.since > 6000 && receiver.stats.shown > 20 && receiver.stats.caught < 0.4;
  return slow ? 'Reading poorly. On the computer, open Settings and move the slider towards Easier to scan.' : null;
}

function stop(): void {
  outline([]);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  cancelFrame();
  workers.forEach((w) => w.terminate());
  workers = idle = [];
  $('viewfinder').hidden = true;
  $('cameraChoice').hidden = false;
  awake();
}

function fail(message: string): void {
  stop();
  if (receiver.complete) receiver.reset(); // the rebuilt file was damaged: start over
  // Blocks already received are kept for the next start.
  const done = Math.floor(receiver.progress * 100);
  status.textContent = done ? `${message} ${done}% is safe.` : message;
  progress.hidden = !done;
  startButton.textContent = done ? 'Carry on receiving' : 'Start camera';
  startButton.hidden = false;
}

function showNote({ bytes }: ReceivedFile): void {
  const text = new TextDecoder().decode(bytes);
  noteText.textContent = text;
  copyButton.textContent = 'Copy';
  const address = noteLink(text);
  openLink.hidden = !address;
  if (address) openLink.href = address;
  note.hidden = false;
  status.textContent = 'Got your text.';
  $('promptText').textContent = text;
  $('promptCopy').textContent = 'Copy to clipboard';
  prompt.showModal();
}

/** The measurements, tucked away for when a transfer is slow. */
function report(text: string): void {
  details.textContent = text;
  $('tech').hidden = !text;
}

/** What is needed to find what limits the speed. Nothing about the file but its size. */
function metrics() {
  const seconds = (performance.now() - tally.since) / 1000;
  const { stats } = receiver;
  const scans = Math.max(1, tally.scans);
  return {
    route: 'qr',
    packageBytes: receiver.totalLen,
    seconds,
    bytesPerSecond: ((1 - tally.from) * receiver.totalLen) / seconds,
    startProgress: tally.from,
    blockSize: receiver.blockSize,
    codesOnScreen: tally.codes[2]! > 0 ? 2 : 1,
    codesShownPerSecond: stats.shown / seconds,
    codesCaught: stats.caught,
    caughtLeft: stats.caughtOn(0),
    caughtRight: stats.caughtOn(1),
    readsPerCode: stats.readsPerCode,
    cameraSetting: camera.value,
    width: canvas.width,
    height: canvas.height,
    cameraFps: tally.frames / seconds,
    framesSkipped: tally.skipped / Math.max(1, tally.frames),
    scansPerSecond: tally.scans / seconds,
    msPerScan: tally.scanMs / scans,
    scansWithCodes: tally.codes.map((n) => n / scans),
    secondTries: tally.rescued,
    scanners: SCANNERS,
    cores: navigator.hardwareConcurrency,
    device: navigator.userAgent,
  };
}

/** Sends them to the computer. Says so on the page if that fails; the file is fine. */
async function saveMetrics(entry: ReturnType<typeof metrics> & { ok: boolean; fileKind?: string; fileBytes?: number }): Promise<void> {
  try {
    const reply = await fetch(new URL('stats', location.href), { method: 'POST', body: JSON.stringify(entry) });
    if (!reply.ok) throw new Error(String(reply.status));
  } catch {
    details.textContent += ' · These figures could not be saved on the computer.';
    $('tech').hidden = false;
  }
}

async function finish(): Promise<void> {
  const entry = metrics();
  // Before the camera stops: the figures describe the transfer just done.
  const seconds = (performance.now() - tally.since) / 1000;
  // Too short to measure: a note or a tiny file arrives in a single scan.
  const summary =
    seconds < 1 ? '' : `${formatSize(Math.round(((1 - tally.from) * receiver.totalLen) / seconds))}/s on average over ${formatTime(seconds)} · ${measurements()}`;
  stop();
  progress.value = 1;
  status.textContent = 'Rebuilding the file…';
  try {
    received = await receiver.file();
  } catch (error) {
    if (__SAVE_STATS__) void saveMetrics({ ...entry, ok: false });
    return fail((error as Error).message);
  }
  report(summary);
  if (__SAVE_STATS__) {
    // The type of file, not its name.
    const extension = /\.([a-z0-9]{1,8})$/i.exec(received.name)?.[1]?.toLowerCase() ?? '';
    void saveMetrics({ ...entry, ok: true, fileKind: extension, fileBytes: received.bytes.length });
  }
  progress.hidden = true;
  $('done').hidden = false;
  if (received.type === NOTE_TYPE) showNote(received);
  else {
    status.textContent = `Got it! ${received.name} (${formatSize(received.bytes.length)}) arrived complete.`;
    saveButton.hidden = false;
  }
  againButton.hidden = false;
}

function onScan(worker: Worker, reply: ScanReply): void {
  if (!stream) return;
  idle.push(worker);
  if ('error' in reply) return fail(reply.error);
  outline(reply.outlines);
  const now = performance.now();
  const before = receiver.stats;
  let found = false;
  for (const code of reply.codes) found = receiver.accept(code) || found;
  // A new file or setting on screen: measure it from the start.
  if (receiver.stats !== before) {
    tally = newTally();
    startedAt = 0;
  }
  if (!receiver.totalLen) return;
  tally.scans++;
  if (reply.rescued) tally.rescued++;
  tally.scanMs += reply.ms;
  tally.codes[Math.min(2, reply.codes.length)]!++;
  if (receiver.complete) return void finish();

  progress.hidden = false;
  progress.value = receiver.progress;
  if (!startedAt) {
    startedAt = now;
    startedProgress = receiver.progress;
  }
  const seconds = (now - startedAt) / 1000;
  const rate = seconds > 1 ? ((receiver.progress - startedProgress) * receiver.totalLen) / seconds : 0;
  const left =
    rate > 0 ? `, about ${formatTime(((1 - receiver.progress) * receiver.totalLen) / rate)} left at ${formatSize(Math.round(rate))}/s` : '';
  const help = advice();
  status.textContent = !found
    ? `${Math.floor(receiver.progress * 100)}% done. Point back at the codes.`
    : `${Math.floor(receiver.progress * 100)}% done${left}${help ? `. ${help}` : ''}`;
  report(measurements());
}

/** Hand each new camera frame to a free scanner; skip it if all are busy. */
function capture(): void {
  if (!stream) return;
  const worker = idle.pop();
  tally.frames++;
  if (!worker) tally.skipped++;
  const { videoWidth, videoHeight } = video;
  if (worker && videoWidth > 0) {
    const shrink = Math.min(1, 1920 / Math.max(videoWidth, videoHeight));
    const width = Math.round(videoWidth * shrink);
    const height = Math.round(videoHeight * shrink);
    // The phone may be turned at any time, which swaps the two.
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(video, 0, 0, width, height);
    const image = context.getImageData(0, 0, width, height);
    worker.postMessage(image, [image.data.buffer]);
  } else if (worker) {
    idle.push(worker);
  }
  nextFrame();
}

/** The request for the next frame that has not been answered yet. */
let frameRequest = 0;

function nextFrame(): void {
  if ('requestVideoFrameCallback' in video) frameRequest = video.requestVideoFrameCallback(capture);
  else frameRequest = requestAnimationFrame(capture);
}

/** A request left waiting when the camera stops would start a second loop with the next one. */
function cancelFrame(): void {
  if ('cancelVideoFrameCallback' in video) video.cancelVideoFrameCallback(frameRequest);
  else cancelAnimationFrame(frameRequest);
}

async function start(): Promise<void> {
  startButton.hidden = true;
  $('cameraChoice').hidden = true;
  report('');
  $('done').hidden = true;
  status.textContent = 'Starting camera…';
  const [width, height, frameRate] = camera.value.split('x').map(Number);
  try {
    await loadRust(); // reads the packets
    if (!navigator.mediaDevices) throw new Error('The camera needs a secure (https) address.');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'environment', width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: frameRate } },
    });
    video.srcObject = stream;
    $('viewfinder').hidden = false;
    await video.play();
  } catch (error) {
    const denied = (error as Error).name === 'NotAllowedError';
    return fail(
      denied
        ? 'Camera access was refused. On iPhone: Settings → Apps → Safari → Camera → Ask or Allow, then reload.'
        : `Could not start the camera: ${(error as Error).message}`,
    );
  }
  workers = Array.from({ length: SCANNERS }, () => {
    const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<ScanReply>) => onScan(worker, data);
    worker.onerror = () => fail('The scanner failed to load. Reload the page.');
    return worker;
  });
  idle = [...workers];
  // iOS ends the camera for calls and the like.
  stream.getVideoTracks()[0]!.onended = () => fail('The camera stopped.');
  receiver.resume();
  tally = newTally();
  startedAt = 0;
  status.textContent = 'Point at the codes on your computer. A yellow outline shows what is being read.';
  awake();
  nextFrame();
}

async function save(): Promise<void> {
  if (!received) return;
  const file = new File([received.bytes], received.name, { type: received.type || 'application/octet-stream' });
  // The iOS share sheet offers "Save to Files" and "Save Image"; elsewhere, download.
  if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      status.textContent = `Done. ${file.name} is wherever you chose to save it: Files or Photos.`;
      return;
    } catch (error) {
      if ((error as Error).name === 'AbortError') return;
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  status.textContent = `${file.name} is in your downloads.`;
}

startButton.addEventListener('click', () => void start());
saveButton.addEventListener('click', () => void save());
/** iOS only lets a page write the clipboard in answer to a tap. */
async function copyNote(): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(noteText.textContent ?? '');
    copyButton.textContent = 'Copied';
    return true;
  } catch {
    copyButton.textContent = 'Select the text to copy it';
    return false;
  }
}
copyButton.addEventListener('click', () => void copyNote());
$('promptCopy').addEventListener('click', () => {
  // Stay open on failure: the text is right there to select.
  void copyNote().then((copied) => {
    if (copied) prompt.close();
    else $('promptCopy').textContent = 'Could not copy: select the text';
  });
});
// Coming back to the page can leave the picture frozen.
document.addEventListener('visibilitychange', () => {
  if (stream && document.visibilityState === 'visible') void video.play().catch(() => {});
});
againButton.addEventListener('click', () => {
  received = null;
  receiver.reset();
  startButton.textContent = 'Start camera';
  saveButton.hidden = againButton.hidden = true;
  note.hidden = true;
  noteText.textContent = '';
  $('done').hidden = true;
  report('');
  progress.hidden = true;
  progress.value = 0;
  void start();
});
