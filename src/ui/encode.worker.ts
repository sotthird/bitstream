/** Draws QR codes ahead of time, so two codes per frame still keep up. */
import { qrModules } from '../core/qr';
import { loadRust } from '../core/rust';

export interface Matrix {
  size: number;
  cells: Uint8Array;
}

const ready = loadRust();

onmessage = async ({ data }: MessageEvent<{ id: number; bytes: Uint8Array }>) => {
  await ready;
  const { size, cells } = qrModules(data.bytes);
  postMessage({ id: data.id, matrix: { size, cells } satisfies Matrix }, { transfer: [cells.buffer] });
};
