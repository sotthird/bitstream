/**
 * The AirDrop sign drawn in characters: a dot inside three rings, open at the foot. How it
 * pulses, its colour and the words under it say what AirDrop is doing.
 */
export type AirdropMood = 'missing' | 'off' | 'starting' | 'on' | 'asking' | 'receiving' | 'saved' | 'stopping' | 'failed';

const WIDTH = 29;
const HEIGHT = 15;
/** A character cell is about half as wide as it is tall. */
const NARROW = 0.52;
const RADII = [0, 2.4, 4.6, 6.8];
/** From faint to full. */
const INK = '.:+*#@';

/** `beat` is pulses a second; `travel` sends them outwards (positive) or inwards; `floor` to `peak` is how strong. */
const MOODS: Record<AirdropMood, { label: string; beat: number; travel: number; floor: number; peak: number }> = {
  missing: { label: 'AirDrop is not set up', beat: 0, travel: 0, floor: 0.2, peak: 0.2 },
  off: { label: 'AirDrop is off', beat: 0.25, travel: 0, floor: 0.1, peak: 0.35 },
  starting: { label: 'Turning on…', beat: 1.1, travel: 1, floor: 0.1, peak: 1 },
  on: { label: 'AirDrop is on. Waiting for your iPhone', beat: 0.8, travel: 1, floor: 0.35, peak: 1 },
  asking: { label: 'Your iPhone is asking. Answer below', beat: 1.6, travel: 0, floor: 0.4, peak: 1 },
  receiving: { label: 'Receiving…', beat: 1.8, travel: -1, floor: 0.2, peak: 1 },
  saved: { label: 'File saved. AirDrop is still on', beat: 0.5, travel: 0, floor: 0.7, peak: 1 },
  stopping: { label: 'Turning off…', beat: 1.1, travel: -1, floor: 0.05, peak: 0.6 },
  failed: { label: 'AirDrop stopped with an error', beat: 0, travel: 0, floor: 0.6, peak: 0.6 },
};

/** Which part of the sign a cell belongs to: 0 the dot, 1 to 3 a ring, null for empty. */
function ringAt(column: number, row: number): number | null {
  const x = (column - (WIDTH - 1) / 2) * NARROW;
  const y = row - (HEIGHT - 1) / 2;
  const r = Math.hypot(x, y);
  if (r <= 1) return 0;
  // The opening at the foot, seventy degrees wide.
  if (Math.abs(Math.atan2(x, y)) < 0.61) return null;
  const ring = RADII.findIndex((radius, i) => i > 0 && Math.abs(r - radius) < 0.5);
  return ring > 0 ? ring : null;
}

export function airdropIcon(root: HTMLElement): (mood: AirdropMood) => void {
  const picture = document.createElement('pre');
  picture.setAttribute('aria-hidden', 'true');
  const label = document.createElement('p');
  const rings: HTMLElement[][] = RADII.map(() => []);
  for (let row = 0; row < HEIGHT; row++) {
    for (let column = 0; column < WIDTH; column++) {
      const ring = ringAt(column, row);
      if (ring === null) picture.append(' ');
      else {
        const cell = document.createElement('span');
        picture.append(cell);
        rings[ring]!.push(cell);
      }
    }
    picture.append('\n');
  }
  root.append(picture, label);

  let mood: AirdropMood = 'off';
  let time = 0;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const draw = () => {
    const { beat, travel, floor, peak } = MOODS[mood];
    rings.forEach((cells, i) => {
      const wave = still || !beat ? 1 : (1 + Math.cos((time * beat - i * 0.22 * travel) * Math.PI * 2)) / 2;
      const strength = floor + (peak - floor) * wave;
      const glyph = INK[Math.round(strength * (INK.length - 1))]!;
      for (const cell of cells) {
        cell.textContent = glyph;
        cell.style.opacity = String(0.35 + strength * 0.65);
      }
    });
  };
  const show = (next: AirdropMood) => {
    mood = next;
    root.dataset.mood = mood;
    label.textContent = MOODS[mood].label;
    draw();
  };
  show(mood);
  if (!still) {
    setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      time += 0.08;
      draw();
    }, 80);
  }
  return (next) => {
    if (next !== mood) show(next);
  };
}
