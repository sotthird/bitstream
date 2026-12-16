/**
 * The logo: a white orb of ASCII characters, lit from the upper left, that floats over its
 * shadow. Under the mouse it leans towards the pointer, spins faster, and the characters
 * scatter from where it touches before drifting back.
 */

/** From the dim side to the lit side. */
const SHADES = '·:-=+*#';
/** The direction the light comes from: left, up and towards the viewer. */
const LIGHT = [-0.5, -0.6, 0.62] as const;
const NOISE = '#%&$@*+=<>/\\|01';
/** The orb at its smallest header size, in CSS pixels; a larger one is measured from this. */
const BASE = 168;
/** Height over width: room below the ball for its bob and its shadow. */
const TALL = 178 / BASE;
interface Point {
  lon: number;
  lat: number;
  /** How far the pointer has pushed it from its place. */
  dx: number;
  dy: number;
}

/** Points spread evenly over the ball. */
function sphere(count: number): Point[] {
  return Array.from({ length: count }, (_, i) => ({ lon: (i * 2.39996) % (Math.PI * 2), lat: Math.asin(1 - (2 * (i + 0.5)) / count), dx: 0, dy: 0 }));
}

/** True while the page is busy with codes: the animation must not take time from them. */
const busy = () => document.body.classList.contains('sending') || document.getElementById('viewfinder')?.hidden === false;

function orb(brand: HTMLElement): void {
  const canvas = document.createElement('canvas');
  canvas.className = 'orb';
  canvas.setAttribute('aria-hidden', 'true');
  const context = canvas.getContext('2d');
  if (!context) return;
  brand.setAttribute('aria-label', 'Bitstream home');
  const name = document.createElement('span');
  name.className = 'brand-name';
  name.textContent = 'BitStream';
  brand.replaceChildren(canvas, name);

  let points: Point[] = [];
  let width = BASE;
  let height = BASE * TALL;
  let font = '';
  /** Fits the drawing to the size the style sheet gives the canvas: a bigger ball gets more characters. */
  const fit = () => {
    width = canvas.clientWidth || BASE;
    height = width * TALL;
    const ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    context.scale(ratio, ratio);
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const grown = width / BASE;
    points = sphere(Math.round(560 * Math.min(2.2, Math.max(0.3, grown))));
    font = `800 ${Math.round(11 * Math.min(1.5, Math.max(0.6, Math.sqrt(grown))))}px ui-monospace, 'DejaVu Sans Mono', monospace`;
  };
  /** Where the pointer is, in canvas pixels; null when it is elsewhere. */
  let pointer: { x: number; y: number } | null = null;
  let focused = false;
  let spin = 0;
  let speed = 0.5;
  let tiltX = 0.25;
  let tiltY = 0;
  let last = performance.now();

  const draw = (time: number, still: boolean) => {
    const elapsed = Math.min(0.05, (time - last) / 1000);
    last = time;
    const lively = pointer !== null || focused;
    speed += ((lively ? 1.6 : 0.5) - speed) * 0.08;
    if (!still) spin -= speed * elapsed;
    tiltX += ((pointer ? 0.25 - (pointer.y / height - 0.45) * 1.1 : 0.25) - tiltX) * 0.1;
    tiltY += ((pointer ? (pointer.x / width - 0.5) * 1.1 : 0) - tiltY) * 0.1;

    const lift = still ? 0 : Math.sin(time / 620);
    const grown = width / BASE;
    const radius = 72 * grown;
    const reach = radius / 2;
    const cx = width / 2;
    const cy = height / 2 - (7 + lift * 6) * grown;
    context.clearRect(0, 0, width, height);
    context.globalAlpha = 0.35 - lift * 0.1;
    context.fillStyle = '#05061a';
    context.beginPath();
    context.ellipse(cx, height - 7 * grown, (44 - lift * 8) * grown, 5 * grown, 0, 0, Math.PI * 2);
    context.fill();

    context.font = font;
    context.fillStyle = '#fff';
    for (const point of points) {
      // Turn about the upright axis, then tip towards the viewer.
      const lon = point.lon + spin + tiltY;
      const x = Math.cos(point.lat) * Math.sin(lon);
      const y0 = Math.sin(point.lat);
      const z0 = Math.cos(point.lat) * Math.cos(lon);
      const y = y0 * Math.cos(tiltX) - z0 * Math.sin(tiltX);
      const z = y0 * Math.sin(tiltX) + z0 * Math.cos(tiltX);
      const scale = 1 + z * 0.08;
      const px = cx + x * radius * scale;
      const py = cy + y * radius * scale;

      let pushX = 0;
      let pushY = 0;
      if (pointer && z > 0) {
        const away = Math.hypot(px - pointer.x, py - pointer.y);
        if (away < reach) {
          const force = ((reach - away) * 0.8) / (away || 1);
          pushX = (px - pointer.x) * force;
          pushY = (py - pointer.y) * force;
        }
      }
      point.dx += (pushX - point.dx) * 0.18;
      point.dy += (pushY - point.dy) * 0.18;
      const scattered = Math.hypot(point.dx, point.dy) > 3;

      // How squarely this part of the ball faces the light; the far side shows through faintly.
      const lit = Math.max(0, x * LIGHT[0] + y * LIGHT[1] + z * LIGHT[2]);
      const shade = SHADES[Math.min(SHADES.length - 1, Math.floor(lit * SHADES.length))]!;
      context.globalAlpha = z > 0 ? 0.3 + lit * 0.7 : 0.14;
      context.globalAlpha = z > 0 ? 0.3 + lit * 0.7 : 0.14;
      context.fillText(scattered ? NOISE[Math.floor(Math.random() * NOISE.length)]! : shade, px + point.dx, py + point.dy);
    }
    context.globalAlpha = 1;
  };

  const track = (event: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    pointer = { x: ((event.clientX - box.left) / box.width) * width, y: ((event.clientY - box.top) / box.height) * height };
  };
  brand.addEventListener('pointerenter', track);
  brand.addEventListener('pointermove', track);
  for (const type of ['pointerleave', 'pointercancel']) brand.addEventListener(type, () => (pointer = null));
  brand.addEventListener('focus', () => (focused = true));
  brand.addEventListener('blur', () => (focused = false));

  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Also the first drawing. A canvas is blank after resizing, so it is redrawn even while busy.
  new ResizeObserver(() => {
    fit();
    draw(last, still);
  }).observe(canvas);
  if (still) return;
  const frame = (time: number) => {
    if (!busy()) draw(time, false);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

for (const brand of document.querySelectorAll<HTMLElement>('.brand')) orb(brand);
