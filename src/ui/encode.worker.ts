/** Draws QR codes ahead of time, so two codes per frame still keep up. */
import { qrModules } from '../core/qr';

export interface Matrix {
  size: number;
  cells: Uint8Array;
}

onmessage = ({ data }: MessageEvent<{ id: number; bytes: Uint8Array }>) => {
  const { size, dark } = qrModules(data.bytes);
  const cells = new Uint8Array(size * size);
  for (let i = 0; i < cells.length; i++) cells[i] = dark(Math.floor(i / size), i % size) ? 1 : 0;
  postMessage({ id: data.id, matrix: { size, cells } satisfies Matrix }, { transfer: [cells.buffer] });
};
