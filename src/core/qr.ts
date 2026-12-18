import { qrEncode } from './rust.ts';

export interface Modules {
  size: number;
  /** One byte per module, row by row: 1 is dark. */
  cells: Uint8Array<ArrayBuffer>;
  dark: (row: number, col: number) => boolean;
}

export type EccLevel = 'L' | 'M' | 'Q';

/**
 * The most error correction that does not mean fewer bytes per code: it repairs glare,
 * smudges and small covered patches. Large codes are too full for more than the lightest.
 */
export function eccFor(length: number): EccLevel {
  if (length <= 917) return 'Q'; // 900 bytes of file plus the packet header
  if (length <= 1517) return 'M';
  return 'L';
}

/** Encode raw bytes as the smallest QR code that holds them. Needs loadRust() first. */
export function qrModules(bytes: Uint8Array, level: EccLevel = eccFor(bytes.length)): Modules {
  const { size, cells } = qrEncode(bytes, { L: 0, M: 1, Q: 2 }[level]);
  return { size, cells, dark: (row: number, col: number) => cells[row * size + col] === 1 };
}
