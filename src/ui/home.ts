/** The home page: a picture made of blocks, which assembles and then keeps changing. */
import { animate } from 'motion';
import './offline';
import { placeIcons, pressable } from './effects';
import { leaveFrom } from './morph';

const SIZE = 21;
const mosaic = document.getElementById('mosaic')!;
const still = matchMedia('(prefers-reduced-motion: reduce)');

/** The three corner squares every QR code has; null elsewhere. */
function finder(x: number, y: number): boolean | null {
  for (const [left, top] of [[0, 0], [SIZE - 7, 0], [0, SIZE - 7]] as const) {
    const dx = x - left;
    const dy = y - top;
    if (dx < -1 || dx > 7 || dy < -1 || dy > 7) continue;
    const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
    return ring <= 1 || ring === 3;
  }
  return null;
}

const data: HTMLElement[] = [];
const delays: number[] = [];
const cells = Array.from({ length: SIZE * SIZE }, (_, i) => {
  const [x, y] = [i % SIZE, Math.floor(i / SIZE)];
  const cell = document.createElement('i');
  const corner = finder(x, y);
  if (corner === null) {
    data.push(cell);
    cell.classList.toggle('off', Math.random() < 0.5);
  } else cell.className = corner ? 'finder' : 'off';
  delays.push(Math.hypot(x - SIZE / 2, y - SIZE / 2) * 0.045);
  return cell;
});
mosaic.append(...cells);
leaveFrom(mosaic, document.querySelectorAll<HTMLAnchorElement>('.route.send, .route:not(.send, .light, .receive)'));
placeIcons();
pressable();

if (!still.matches) {
  // A stagger across the grid, from the middle outwards.
  void animate(cells, { scale: [0, 1] }, { delay: (i) => delays[i]!, type: 'spring', stiffness: 380, damping: 22 });
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    for (let n = 0; n < 9; n++) data[Math.floor(Math.random() * data.length)]!.classList.toggle('off');
  }, 420);
}
