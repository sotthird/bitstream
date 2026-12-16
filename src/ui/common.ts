import './offline';

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function formatSize(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1000).toFixed(1)} KB`;
  return `${(n / 1e6).toFixed(1)} MB`;
}

export function formatTime(seconds: number): string {
  const s = Math.ceil(seconds);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** Keeps the screen on; browsers drop the lock whenever the page is hidden. */
export function keepAwake(wanted: () => boolean): () => void {
  let lock: WakeLockSentinel | null = null;
  const update = async () => {
    if (!wanted()) {
      await lock?.release();
      lock = null;
    } else if (document.visibilityState === 'visible' && (!lock || lock.released)) {
      lock = (await navigator.wakeLock?.request('screen')) ?? null;
    }
  };
  const safely = () => void update().catch(() => {});
  document.addEventListener('visibilitychange', safely);
  return safely;
}

const isCheckbox = (control: Element): control is HTMLInputElement =>
  control instanceof HTMLInputElement && control.type === 'checkbox';

/** Restores a setting from the last visit and saves it whenever it changes. */
export function remember(control: HTMLSelectElement | HTMLInputElement, key: string): void {
  const name = `bitstream.${key}`;
  // Storage can be unavailable (private browsing, blocked); settings then just reset.
  try {
    const saved = localStorage.getItem(name);
    const known = !(control instanceof HTMLSelectElement) || [...control.options].some((o) => o.value === saved);
    if (saved !== null && known) {
      if (isCheckbox(control)) control.checked = saved === 'true';
      else control.value = saved;
    }
  } catch {}
  control.addEventListener('change', () => {
    try {
      localStorage.setItem(name, isCheckbox(control) ? String(control.checked) : control.value);
    } catch {}
  });
}
