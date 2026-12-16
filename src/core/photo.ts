/** The rules for sending a smaller copy of a photo. The re-encoding itself is in ui/shrink.ts. */

/** JPEG quality of the smaller copy. */
export const PHOTO_QUALITY = 0.85;

/** A copy that saves less than 30% is not worth losing the original for. */
export function worthSending(originalLength: number, copyLength: number): boolean {
  return copyLength <= originalLength * 0.7;
}

/** A PNG copy loses no quality, so less saving justifies it: 5%. */
export function worthSendingPng(originalLength: number, copyLength: number): boolean {
  return copyLength <= originalLength * 0.95;
}

/** Where the segment starting with this marker and name is, from its FF to its end. */
function findSegment(jpeg: Uint8Array, marker: number, name: string): [number, number] | null {
  // Segments follow the two bytes of the start marker, each with its length.
  for (let at = 2; at + 4 <= jpeg.length && jpeg[at] === 0xff; ) {
    const type = jpeg[at + 1]!;
    if (type === 0xda) break; // the picture itself starts here
    const end = at + 2 + ((jpeg[at + 2]! << 8) | jpeg[at + 3]!);
    if (end > jpeg.length) break;
    if (type === marker && [...name].every((c, i) => jpeg[at + 4 + i] === c.charCodeAt(0))) return [at, end];
    at = end;
  }
  return null;
}

/**
 * Changes an Exif segment to describe the copy: its pixels are already upright, and the
 * old preview picture does not belong to it. Returns false if the segment is malformed.
 */
function adapt(segment: Uint8Array): boolean {
  try {
    // FF E1, length, "Exif\0\0", then a TIFF structure that all offsets count from.
    const tiff = new DataView(segment.buffer, segment.byteOffset + 10, segment.byteLength - 10);
    const little = tiff.getUint16(0) === 0x4949;
    const first = tiff.getUint32(4, little);
    const entries = tiff.getUint16(first, little);
    for (let i = 0; i < entries; i++) {
      const entry = first + 2 + i * 12;
      if (tiff.getUint16(entry, little) === 0x0112) tiff.setUint16(entry + 8, 1, little);
    }
    // No link to a second directory, which is where the preview is listed.
    tiff.setUint32(first + 2 + entries * 12, 0, little);
    return true;
  } catch {
    return false; // an offset pointed outside the segment
  }
}

/** The copy with the original's photo details (date, camera, location) put into it. */
export function carryExif(original: Uint8Array, copy: Uint8Array): Uint8Array<ArrayBuffer> {
  const found = findSegment(original, 0xe1, 'Exif\0\0');
  const segment = found && original.slice(...found);
  if (!segment || !adapt(segment)) return new Uint8Array(copy);
  // Exif goes straight after the start marker, in place of the encoder's JFIF header.
  const jfif = findSegment(copy, 0xe0, 'JFIF\0');
  const rest = copy.subarray(jfif?.[0] === 2 ? jfif[1] : 2);
  const out = new Uint8Array(2 + segment.length + rest.length);
  out.set(copy.subarray(0, 2));
  out.set(segment, 2);
  out.set(rest, 2 + segment.length);
  return out;
}
