/**
 * Icons (Lucide) and movement (Motion) for the pages. Looping animations are CSS, in
 * style.css. Nothing moves for someone who has asked their device to reduce motion.
 */
import {
  Check, CircleCheck, createElement, Download, File, FileArchive, FileImage, FileMusic, FileText, FileVideo,
  Camera, Inbox, QrCode, Radar, Upload, Wifi, X, type IconNode,
} from 'lucide';
import { animate, arc, press, stagger } from 'motion';

const still = matchMedia('(prefers-reduced-motion: reduce)');

const NAMED = { accept: Check, decline: X, done: CircleCheck, radar: Radar, upload: Upload, wifi: Wifi, download: Download, qr: QrCode, camera: Camera, inbox: Inbox };
export type IconName = keyof typeof NAMED;

const draw = (node: IconNode, extra: string): SVGElement => createElement(node, { class: `icon ${extra}`, 'aria-hidden': 'true' });

export const icon = (name: IconName, extra = ''): SVGElement => draw(NAMED[name], extra);

const TYPES: [RegExp, IconNode][] = [
  [/\.(jpe?g|png|gif|webp|heic|heif|avif|svg|bmp|tiff?)$/i, FileImage],
  [/\.(mp4|mov|m4v|webm|mkv|avi)$/i, FileVideo],
  [/\.(mp3|m4a|wav|flac|ogg|aac)$/i, FileMusic],
  [/\.(zip|gz|tgz|tar|7z|rar|xz|bz2)$/i, FileArchive],
  [/\.(pdf|txt|md|docx?|pages|rtf|csv|xlsx?|pptx?)$/i, FileText],
];

export const fileIcon = (name: string): SVGElement => draw(TYPES.find(([ending]) => ending.test(name))?.[1] ?? File, 'type');

/** Puts an icon at the start of every element marked data-icon="name". */
export function placeIcons(): void {
  for (const host of document.querySelectorAll<HTMLElement>('[data-icon]')) host.prepend(icon(host.dataset.icon as IconName));
}

/** Something that has just changed: it rises into place. */
export function enter(element: Element): void {
  if (still.matches) return;
  animate(element, { opacity: [0, 1], y: [12, 0] }, { duration: 0.3, ease: 'easeOut' });
}

/** Buttons and the home routes give under a finger or the Enter key, and spring back. */
export function pressable(selector = 'button:not(.hold), .button:not(.files .button), .route'): void {
  if (still.matches) return;
  press(selector, (element) => {
    animate(element, { scale: 0.96 }, { type: 'spring', stiffness: 700, damping: 30 });
    return () => void animate(element, { scale: 1 }, { type: 'spring', stiffness: 500, damping: 14 });
  });
}

/**
 * Runs `act` once the button has been held for a moment, for a step that should not happen
 * by a stray click. From the keyboard or a screen reader, a click asks for confirmation.
 */
export function holdToRun(button: HTMLElement, wanted: () => boolean, act: () => void, question: string): void {
  let holding: ReturnType<typeof animate> | undefined;
  /** A hold has just run `act`; letting go of it is not a click on whatever the button became. */
  let ran = false;
  const release = () => {
    holding?.stop();
    holding = undefined;
    button.style.setProperty('--held', '0');
  };
  button.addEventListener('pointerdown', (event) => {
    ran = false;
    if (!wanted() || event.button !== 0) return;
    release();
    holding = animate(0, 1, {
      duration: 0.9,
      ease: 'linear',
      onUpdate: (value) => button.style.setProperty('--held', String(value)),
      onComplete: () => {
        release();
        ran = true;
        act();
      },
    });
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, release);
  // Added before the page's own click listeners, so that it can keep a click from them.
  button.addEventListener('click', (event) => {
    if (ran && event.detail !== 0) {
      ran = false;
      event.stopImmediatePropagation();
      return;
    }
    // A click without a pointer has no count.
    if (wanted() && event.detail === 0 && confirm(question)) act();
  });
}

/** A square leaves `from` and travels in an arc to `to`: that is where the file went. */
export function fly(from: Element, to: Element): void {
  if (still.matches) return;
  const start = from.getBoundingClientRect();
  const end = to.getBoundingClientRect();
  const parcel = document.createElement('div');
  parcel.className = 'parcel';
  document.body.append(parcel);
  void animate(
    parcel,
    { x: [start.x + start.width / 2, end.x + 8], y: [start.y + start.height / 2, end.y + 8], rotate: [0, 180], scale: [1.6, 0.7] },
    { duration: 0.75, ease: 'easeInOut', path: arc({ strength: 0.6 }) },
  ).then(() => parcel.remove());
}

/** Calls `then` each time a hidden element is shown. */
export function whenShown(element: HTMLElement, then: () => void): void {
  new MutationObserver(() => {
    if (!element.hidden) then();
  }).observe(element, { attributes: true, attributeFilter: ['hidden'] });
}

/** An iPhone is asking: a spring, so that it catches the eye. */
export function pop(element: Element): void {
  if (still.matches) return;
  animate(element, { opacity: [0, 1], scale: [0.9, 1] }, { type: 'spring', stiffness: 420, damping: 24 });
}

/** Rows that are new to the list slide in one after another. */
export function slideIn(rows: Element[]): void {
  if (still.matches || !rows.length) return;
  animate(rows, { opacity: [0, 1], x: [-28, 0] }, { delay: stagger(0.07), type: 'spring', stiffness: 320, damping: 28 });
}

/** Draws the strokes of an icon, one after the other. */
export function drawIn(svg: SVGElement): void {
  if (still.matches) return;
  [...svg.children].forEach((stroke, i) => animate(stroke, { pathLength: [0, 1] }, { duration: 0.45, delay: i * 0.25, ease: 'easeInOut' }));
}
