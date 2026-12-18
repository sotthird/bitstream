/**
 * Turns the home page into the page its link leads to. The two are separate documents, so the
 * home page leaves a note of how it looked, and the next page draws that over itself and then
 * moves each piece into the part of the page that it becomes: the picture into the code, the
 * headline into the title, and the four tiles into the page's own panels.
 */
import type { Matrix } from './encode.worker';

const KEY = 'morph';
/** How long the change takes. */
const FOR = 900;
const EASE = 'cubic-bezier(0.65, 0, 0.35, 1)';

interface Page {
  /** Each tile of the home page, and the part of this page it turns into. */
  boxes: readonly (readonly [string, string])[];
  /** Parts that fade in once the tiles have all but arrived. */
  reveal: readonly string[];
}
const TITLE = [['.hero h1', '.page-head h1'], ['.hero p', '.page-head p']] as const;
const SEND = '.route.send';
const AIRDROP = '.route.light';
const WIFI = '.route:not(.send, .light, .receive)';
const RECEIVE = '.route.receive';
const PAGES: Record<string, Page> = {
  '/send.html': {
    boxes: [[SEND, '.send-panel'], [AIRDROP, '.drop'], [WIFI, '.note-input textarea'], [RECEIVE, '.settings summary']],
    reveal: ['.send-panel', '.settings'],
  },
  '/wifi.html': {
    boxes: [[SEND, '.card:has(#file)'], [AIRDROP, '.card:has(#files)'], [WIFI, '#phoneCard'], [RECEIVE, '.card:has(#file) .drop']],
    reveal: ['#phoneCard', '.card:has(#file)', '.card:has(#files)'],
  },
};
/** Lines of text that move and change size. */
const WORDS = TITLE;

/** `cells` has a character for each module: '1' ink, '0' blank, 'f' part of a corner square. */
interface Note {
  at: number; to: string; left: number; top: number; side: number; pad: number; cells: string;
  orb: { left: number; top: number; width: number; height: number; image: string };
  page: { html: string; left: number; top: number; width: number; height: number };
}

/** On the home page: notes down how it looks as the link to Send is followed. */
export function leaveFrom(mosaic: HTMLElement, links: Iterable<HTMLAnchorElement>): void {
  for (const link of links) link.addEventListener('click', (event) => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const { left, top, width } = mosaic.getBoundingClientRect();
    const cells = [...mosaic.children].map((c) => (c.classList.contains('finder') ? 'f' : c.classList.contains('off') ? '0' : '1')).join('');
    const orb = document.querySelector<HTMLCanvasElement>('.brand canvas')!;
    const brand = orb.getBoundingClientRect();
    const home = document.querySelector('main')!;
    const box = home.getBoundingClientRect();
    const note: Note = {
      at: Date.now(), to: new URL(link.href).pathname, left, top, side: width, pad: parseFloat(getComputedStyle(mosaic).paddingLeft), cells,
      orb: { left: brand.left, top: brand.top, width: brand.width, height: brand.height, image: orb.toDataURL() },
      page: { html: home.outerHTML, left: box.left, top: box.top, width: box.width, height: box.height },
    };
    sessionStorage.setItem(KEY, JSON.stringify(note));
  });
}

/** Moves every piece of the redrawn home page onto its counterpart, which takes over from it. */
function transform(layer: HTMLElement, page: Page): void {
  const timing: KeyframeAnimationOptions = { duration: FOR, easing: EASE, fill: 'both' };
  const find = <T extends Element = HTMLElement>(root: ParentNode, at: string) => root.querySelector<T & HTMLElement>(at)!;

  // The words get there first, so that they are not crossing the panel as it appears.
  const early = { ...timing, duration: FOR * 0.7 };

  for (const [from, to] of WORDS) {
    const old = find(layer, from);
    const next = find(document, to);
    const a = old.getBoundingClientRect();
    const b = next.getBoundingClientRect();
    // Sized by the height of one line, so that a headline on two lines does not balloon.
    const scale = parseFloat(getComputedStyle(old).fontSize) / parseFloat(getComputedStyle(next).fontSize);
    old.style.transformOrigin = next.style.transformOrigin = 'left top';
    old.animate(
      [{ transform: 'none', opacity: 1 }, { opacity: 0, offset: 0.55 }, { transform: `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${1 / scale})`, opacity: 0 }],
      early,
    );
    next.animate(
      [{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${scale})`, opacity: 0 }, { opacity: 0, offset: 0.25 }, { transform: 'none', opacity: 1 }],
      early,
    );
  }

  // All are measured before any is taken out of the layout, which would move the rest.
  const boxes = page.boxes.map(([from, to]) => {
    const old = find(layer, from);
    const next = find(document, to);
    return { old, next, a: old.getBoundingClientRect(), b: next.getBoundingClientRect(), look: getComputedStyle(old), goal: getComputedStyle(next) };
  });
  for (const { old, a, b, look, goal } of boxes) {
    // A release has no AirDrop tile: there is nothing to move from.
    if (!a.width) continue;
    const start = { backgroundColor: look.backgroundColor, borderColor: look.borderTopColor, color: look.color };
    Object.assign(old.style, { position: 'fixed', margin: '0', boxSizing: 'border-box', overflow: 'hidden', transition: 'none' });
    old.animate(
      [
        { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px`, opacity: 1, ...start },
        { opacity: 1, offset: 0.7 },
        { left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px`, opacity: 0, backgroundColor: goal.backgroundColor, borderColor: goal.borderTopColor, color: goal.color },
      ],
      timing,
    );
    for (const child of old.children) child.animate([{ opacity: 1 }, { opacity: 0, offset: 0.35 }, { opacity: 0 }], timing);
  }
  // The real panels show once the tiles have all but arrived.
  for (const at of page.reveal) find(document, at).animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], timing);
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** A number from 0 to 1 that looks random but is always the same for the same module. */
const scatter = (i: number) => {
  const n = Math.sin(i * 127.1) * 43758.5453;
  return n - Math.floor(n);
};

/** Takes away the redrawn home page, for a page that has no picture to change it into. */
export function discard(): void {
  document.getElementById('morph-layer')?.remove();
  document.documentElement.classList.remove('arriving');
}

/**
 * On the page opened from home, where a script in its html has already drawn the home page over
 * it, ahead of the first paint. The returned function sets it changing, with `target` the canvas
 * now showing `matrix`. Null if there is nothing to change.
 */
export function arrive(): ((matrix: Matrix, target: HTMLCanvasElement) => void) | null {
  const stored = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  const shown = () => document.documentElement.classList.remove('arriving');
  const layer = document.getElementById('morph-layer');
  const note = stored ? (JSON.parse(stored) as Note) : null;
  if (!note || !layer || !PAGES[note.to]) {
    discard();
    return null;
  }
  // The snapshot of the orb gives way to the real one, once that has had a frame to draw itself.
  requestAnimationFrame(() => requestAnimationFrame(() => layer.querySelector('.orb-still')?.remove()));

  // The orb waits where it sat on the home page, and glides to its place with everything else.
  const brand = document.querySelector<HTMLElement>('.brand')!;
  const now = brand.querySelector('canvas')!.getBoundingClientRect();
  layer.querySelector<HTMLElement>('.brand')!.style.visibility = 'hidden';
  brand.style.position = 'relative';
  brand.style.zIndex = '6';
  const glide = brand.animate([{ transform: `translate(${note.orb.left - now.left}px, ${note.orb.top - now.top}px)` }, { transform: 'none' }], {
    duration: FOR,
    easing: EASE,
    fill: 'both',
  });
  glide.pause();

  const from = Math.round(Math.sqrt(note.cells.length));
  const overlay = document.createElement('canvas');
  overlay.setAttribute('aria-hidden', 'true');
  overlay.style.cssText = 'position:fixed;pointer-events:none;z-index:10;border-radius:3px';
  document.body.append(overlay);
  document.body.classList.add('morphing');
  const done = () => {
    overlay.remove();
    layer.remove();
    shown();
    glide.cancel();
    brand.style.position = brand.style.zIndex = '';
    // Their last frames would otherwise hold on to the real parts of the page.
    for (const animation of document.getAnimations()) if (animation.playState === 'finished') animation.cancel();
    document.body.classList.remove('morphing');
  };
  // Should the code never be drawn, the picture does not stay in the way.
  const giveUp = setTimeout(done, 4000);

  /** One frame, `t` of the way from the picture (0) to the code (1). */
  const draw = (t: number, matrix?: Matrix, end?: DOMRect) => {
    const move = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    const side = mix(note.side, end?.width ?? note.side, move);
    const ratio = window.devicePixelRatio || 1;
    Object.assign(overlay.style, {
      left: `${mix(note.left, end?.left ?? note.left, move)}px`,
      top: `${mix(note.top, end?.top ?? note.top, move)}px`,
      width: `${side}px`,
      height: `${side}px`,
    });
    overlay.width = overlay.height = Math.round(side * ratio);
    const context = overlay.getContext('2d')!;
    context.scale(ratio, ratio);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, side, side);

    const size = matrix?.size ?? from;
    // The white margin goes from the picture's padding to the code's four blank modules.
    const pad = mix(note.pad, ((end?.width ?? note.side) * 4) / (size + 8), move);
    const inner = side - pad * 2;
    const dot = (grid: number, i: number, part: number) => {
      const cell = inner / grid;
      const spare = (cell * (1 - part)) / 2;
      // A hair over, so that neighbours meet without seams.
      context.fillRect(pad + (i % grid) * cell + spare, pad + Math.floor(i / grid) * cell + spare, cell * part + 0.4, cell * part + 0.4);
    };
    const corner = (grid: number, i: number) => {
      const [x, y] = [i % grid, Math.floor(i / grid)];
      return (x < 8 && (y < 8 || y >= grid - 8)) || (y < 8 && x >= grid - 8);
    };
    context.fillStyle = '#05061a';
    for (let i = 0; i < note.cells.length; i++) {
      const part = 1 - clamp((t - 0.1 - scatter(i) * 0.4) / 0.3);
      if (note.cells[i] === '1' && !corner(from, i) && part > 0) dot(from, i, part);
    }
    if (matrix) {
      for (let i = 0; i < matrix.cells.length; i++) {
        const part = clamp((t - 0.35 - scatter(i + 999) * 0.4) / 0.25);
        if (matrix.cells[i] && !corner(size, i) && part > 0) dot(size, i, part);
      }
    }
    // The corner squares stay put: they only change size, and turn from blue to black.
    const unit = inner / mix(from, size, move);
    const colour = `rgb(${Math.round(36 * (1 - move))} ${Math.round(48 * (1 - move))} ${Math.round(217 * (1 - move))})`;
    for (const [right, bottom] of [[0, 0], [1, 0], [0, 1]] as const) {
      const x = pad + right * (inner - 7 * unit);
      const y = pad + bottom * (inner - 7 * unit);
      for (const [inset, fill] of [[0, colour], [1, '#fff'], [2, colour]] as const) {
        context.fillStyle = fill;
        context.fillRect(x + inset * unit, y + inset * unit, (7 - inset * 2) * unit, (7 - inset * 2) * unit);
      }
    }
  };
  draw(0);
  // The same picture, drawn here so that it can change, takes the place of the redrawn one.
  layer.querySelector<HTMLElement>('.mosaic')!.style.visibility = 'hidden';

  return (matrix, target) => {
    clearTimeout(giveUp);
    transform(layer, PAGES[note.to]!);
    glide.play();
    let start = 0;
    const frame = (now: number) => {
      start ||= now;
      const t = clamp((now - start) / FOR);
      draw(t, matrix, target.getBoundingClientRect());
      if (t < 1) requestAnimationFrame(frame);
      else done();
    };
    requestAnimationFrame(frame);
  };
}
