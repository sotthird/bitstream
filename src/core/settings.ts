export interface Settings {
  /** Codes on screen at once. */
  count: 1 | 2;
  /** Bytes of the file in each code. */
  block: number;
  /** How often each code changes per second. */
  fps: number;
}

/** What the slider on the Send page offers, from easiest to scan to fastest. */
export const SPEEDS: readonly Settings[] = [
  { count: 1, block: 300, fps: 6 },
  { count: 1, block: 600, fps: 8 },
  { count: 1, block: 1500, fps: 10 },
  { count: 2, block: 2000, fps: 14 },
  { count: 2, block: 2900, fps: 17 },
];

/** A file this small fits one code, which then never has to change. */
export const STILL_LIMIT = 900;

/**
 * Settings for a package of this many bytes: the calmest ones that still finish within
 * seconds, and only for large files the densest and fastest.
 */
export function autoSettings(length: number): Settings {
  if (length <= STILL_LIMIT) return { count: 1, block: fit(length, STILL_LIMIT), fps: 4 };
  if (length <= 20_000) return { count: 1, block: fit(length, 600), fps: 6 };
  if (length <= 150_000) return { count: 1, block: fit(length, 1500), fps: 10 };
  return { count: 2, block: fit(length, 2900), fps: 17 };
}

/**
 * The block size, at most `target`, that splits the file evenly, so no code is mostly
 * empty. 64 is the smallest a receiver accepts.
 */
function fit(length: number, target: number): number {
  return Math.max(64, Math.ceil(length / Math.ceil(length / target)));
}
