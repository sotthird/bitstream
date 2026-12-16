/**
 * A <progress> shown as a field of blocks. For a transfer they fill in no particular order,
 * as its blocks arrive; for a countdown, in order. The element stays for screen readers and
 * keeps being set as usual.
 */
import { animate } from 'motion';

export function blocks(progress: HTMLProgressElement, columns: number, rows: number, shuffled = true): void {
  const grid = document.createElement('div');
  grid.className = 'blocks';
  grid.setAttribute('aria-hidden', 'true');
  grid.style.setProperty('--columns', String(columns));
  const cells = Array.from({ length: columns * rows }, () => document.createElement('i'));
  grid.append(...cells);
  const order = [...cells];
  for (let i = shuffled ? order.length - 1 : 0; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  progress.after(grid);
  progress.classList.add('visually-hidden');
  const update = () => {
    grid.hidden = progress.hidden;
    const filled = Math.round((progress.value / progress.max) * order.length);
    order.forEach((cell, i) => cell.classList.toggle('on', i < filled));
  };
  new MutationObserver(update).observe(progress, { attributes: true, attributeFilter: ['value', 'hidden', 'max'] });
  update();
}

/** The same figure as a large number that counts up to each new value. */
export function percentage(progress: HTMLProgressElement, figure: HTMLElement): void {
  let shown = 0;
  let counting: ReturnType<typeof animate> | undefined;
  const update = () => {
    figure.hidden = progress.hidden;
    const target = Math.floor((progress.value / progress.max) * 100);
    counting?.stop();
    counting = animate(shown, target, {
      duration: 0.35,
      onUpdate: (value) => {
        shown = value;
        figure.textContent = `${Math.round(value)}%`;
      },
    });
  };
  new MutationObserver(update).observe(progress, { attributes: true, attributeFilter: ['value', 'hidden'] });
  update();
}
