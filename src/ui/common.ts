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
