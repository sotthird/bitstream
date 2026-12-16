import { carryExif, PHOTO_QUALITY, worthSending, worthSendingPng } from '../core/photo';

/** Longer than this and the wait costs more than a PNG usually saves. */
const PNG_TIME_LIMIT = 20_000;

/** The same pixels packed more tightly, or null if that fails or takes too long. */
async function optimizePng(file: File): Promise<File | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const worker = new Worker(new URL('./png.worker.ts', import.meta.url), { type: 'module' });
  const copy = await new Promise<Uint8Array<ArrayBuffer> | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), PNG_TIME_LIMIT);
    const done = (result: Uint8Array<ArrayBuffer> | null) => {
      clearTimeout(timer);
      resolve(result);
    };
    worker.onmessage = ({ data }) => done(data);
    worker.onerror = () => done(null);
    worker.postMessage(bytes, [bytes.buffer]);
  });
  worker.terminate();
  return copy && worthSendingPng(file.size, copy.length) ? new File([copy], file.name, { type: file.type }) : null;
}

/**
 * A smaller copy of a JPEG or PNG, or null to send the file as it is. A JPEG is re-encoded;
 * a PNG is only repacked, so screenshots and transparency come through exactly.
 */
export async function shrink(file: File): Promise<File | null> {
  if (file.type === 'image/png') return optimizePng(file).catch(() => null);
  if (file.type !== 'image/jpeg') return null;
  try {
    // The picture comes out upright, whichever way the camera stored it.
    const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    canvas.getContext('2d')!.drawImage(picture, 0, 0);
    picture.close();
    const encoded = await canvas.convertToBlob({ type: 'image/jpeg', quality: PHOTO_QUALITY });
    const copy = carryExif(new Uint8Array(await file.arrayBuffer()), new Uint8Array(await encoded.arrayBuffer()));
    return worthSending(file.size, copy.length) ? new File([copy], file.name, { type: file.type }) : null;
  } catch {
    return null; // too large or damaged for the browser: the original still travels
  }
}
