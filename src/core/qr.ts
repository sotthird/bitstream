import qrcode from 'qrcode-generator';

export interface Modules {
  size: number;
  dark: (row: number, col: number) => boolean;
}

/** Encode raw bytes as the smallest QR code (error correction L) that holds them. */
export function qrModules(bytes: Uint8Array): Modules {
  const qr = qrcode(0, 'L');
  // The library takes a string and keeps the low byte of each character.
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  qr.addData(binary, 'Byte');
  qr.make();
  return { size: qr.getModuleCount(), dark: (r, c) => qr.isDark(r, c) };
}
