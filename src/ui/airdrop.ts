import type { AirdropStatus } from '../../server/airdrop';
import { $, formatSize } from './common';
import { blocks } from './blocks';
import { enter, holdToRun, icon, placeIcons, pop, pressable } from './effects';
import { airdropIcon } from './airicon';
import { api, findKey, refreshFiles } from './shelf';

/** True only when this computer's own server, which has the shelf, serves the page. */
declare const __WIFI__: boolean;

const status = $('status');
const setMood = airdropIcon($('airdropIcon'));

const airdropButton = $<HTMLButtonElement>('airdropButton');
const airdropInfo = $('airdropInfo');
let airdrop: AirdropStatus['state'] = 'off';
let asked = '';
let answered = '';
/** When the session ends, on this page's clock, so the countdown runs between checks. */
let endsAt = 0;
/** As LIMIT_SECONDS in server/airdrop.ts. */
const SESSION = 180;
let receiving = false;
let saved = '';
/** What the AirDrop card is showing, so that only a change is animated. */
let view = '';

const running = () => airdrop === 'on' || airdrop === 'starting';

function showTime(): void {
  const left = Math.max(0, Math.ceil((endsAt - performance.now()) / 1000));
  const show = airdrop === 'on' && left > 0;
  $('airdropTime').hidden = $('airdropLeft').hidden = !show;
  if (!show) return;
  $('airdropTime').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  $<HTMLProgressElement>('airdropLeft').value = left / SESSION;
}

/** Shown on this computer only: the server answers nobody else. */
async function refreshAirdrop(): Promise<void> {
  const reply = await fetch(api('airdrop/status')).catch(() => null);
  if (!reply?.ok) return;
  const { state, secondsLeft, ask } = (await reply.json()) as AirdropStatus;
  if (state === 'on') {
    const end = performance.now() + secondsLeft * 1000;
    // Small differences are rounding; following them would make the clock stutter.
    if (airdrop !== 'on' || Math.abs(end - endsAt) > 2000) endsAt = end;
  }
  airdrop = state;
  if (!running()) receiving = false;

  const waiting = ask && ask.id !== answered ? ask : undefined;
  $('airdropAsk').hidden = !waiting;
  // Rewritten only for a new request, so a screen reader announces it once.
  if (waiting && waiting.id !== asked) {
    asked = waiting.id;
    saved = '';
    $('airdropAskText').textContent = `${waiting.sender || 'An Apple device'} wants to send:`;
    $('airdropAskFiles').replaceChildren(
      ...waiting.files.map((f) => {
        const item = document.createElement('li');
        item.textContent = `${f.name} · ${formatSize(f.size)}`;
        return item;
      }),
    );
    $('airdropAsk').scrollIntoView({ block: 'nearest' });
    pop($('airdropAsk'));
  }
  document.title = waiting ? 'Accept file? · Bitstream' : 'AirDrop · Bitstream';

  const info = {
    missing: 'In the project folder run “npm run build:airdrop”, then “sudo airdrop/install.sh”.',
    off: saved ? `Saved ${saved}.` : 'This computer goes offline for up to 3 minutes while it waits, then reconnects.',
    starting: 'This takes a few seconds.',
    on: saved && !waiting && !receiving ? `Saved ${saved}. You can send another.` : '',
    stopping: 'Reconnecting to Wi-Fi…',
    failed: 'Try again, or run “journalctl -u bitstream-airdrop” for details.',
  }[state];
  if (airdropInfo.textContent !== info) airdropInfo.textContent = info;
  airdropInfo.hidden = !info;
  airdropInfo.classList.toggle('success', !!saved && !receiving && (state === 'on' || state === 'off'));
  // Shown before starting too: once waiting, there is no network to look anything up.
  $('airdropSteps').hidden = (state !== 'on' && state !== 'off') || !!waiting || receiving || !!saved;
  airdropButton.hidden = state === 'missing' || !!waiting;
  airdropButton.disabled = state === 'stopping';
  airdropButton.className = running() || state === 'stopping' ? 'quiet' : 'primary big hold';
  airdropButton.textContent = running() ? 'Stop and reconnect' : state === 'stopping' ? 'Stopping…' : 'Hold to start receiving';
  $('airdropCard').hidden = false;

  const done = !!saved && !receiving && (state === 'on' || state === 'off');
  setMood(state === 'on' ? (waiting ? 'asking' : receiving ? 'receiving' : done ? 'saved' : 'on') : state);
  const next = [state, waiting?.id, receiving, done && saved].join('|');
  if (next !== view) {
    view = next;
    if (!waiting) enter(airdropInfo.hidden ? $('airdropSteps') : airdropInfo);
  }
  showTime();
}

async function toggleAirdrop(): Promise<void> {
  const stop = running();
  if (!stop) saved = '';
  airdropButton.disabled = true;
  if (!stop) {
    // The server waits a moment before leaving Wi-Fi, so that connected devices hear of it.
    airdropInfo.textContent = 'Telling connected devices…';
    airdropInfo.hidden = false;
  }
  const reply = await fetch(api(`airdrop/${stop ? 'stop' : 'start'}`), { method: 'POST' }).catch(() => null);
  if (reply?.ok) return refreshAirdrop();
  airdropInfo.textContent = 'That did not work. Run “sudo airdrop/install.sh” again.';
  airdropInfo.hidden = false;
  airdropButton.disabled = false;
}

async function answer(accept: boolean): Promise<void> {
  answered = asked;
  receiving = accept;
  $('airdropAsk').hidden = true;
  const reply = await fetch(api('airdrop/answer', { id: asked, accept: accept ? '1' : '0' }), { method: 'POST' }).catch(() => null);
  if (reply?.ok) return refreshAirdrop();
  receiving = false;
  airdropInfo.textContent = 'Too late to answer. Send it again from the iPhone.';
  airdropInfo.hidden = false;
}

$('airdropAccept').addEventListener('click', () => void answer(true));
$('airdropDecline').addEventListener('click', () => void answer(false));
// Starting takes the computer off Wi-Fi, so it takes a deliberate hold; stopping is one click.
holdToRun(airdropButton, () => !running(), () => void toggleAirdrop(), 'This computer will leave Wi-Fi for up to 3 minutes. Start?');
airdropButton.addEventListener('click', () => {
  if (running()) void toggleAirdrop();
});

function setUpEffects(): void {
  placeIcons();
  pressable();
  blocks($<HTMLProgressElement>('airdropLeft'), 36, 1, false);
}

async function start(): Promise<void> {
  setUpEffects();
  if (!__WIFI__) {
    status.textContent = 'AirDrop needs the server on your computer: run npm run phone.';
    return;
  }
  if (!(await findKey()).computer) {
    status.textContent = 'AirDrop is controlled from the computer itself. Open this page there, at its localhost address.';
    return;
  }
  document.body.classList.add('computer');
  setInterval(showTime, 250);
  const again = async () => {
    if (document.visibilityState === 'visible') {
      const added = await refreshFiles($('airdropCard'));
      if (receiving && added.length) {
        receiving = false;
        saved = added.join(', ');
      }
      await refreshAirdrop();
    }
    // Sooner during AirDrop, so that the Accept button appears promptly.
    setTimeout(again, running() ? 800 : 2000);
  };
  await again();
}
void start();
