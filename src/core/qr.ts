import qrcode from 'qrcode-generator';

export interface Modules {
  size: number;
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

/** Encode raw bytes as the smallest QR code that holds them. */
export function qrModules(bytes: Uint8Array, level: EccLevel = eccFor(bytes.length)): Modules {
  const qr = qrcode(0, level);
  // The library takes a string and keeps the low byte of each character.
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  qr.addData(binary, 'Byte');
  qr.make();
  return { size: qr.getModuleCount(), dark: (r, c) => qr.isDark(r, c) };
}
