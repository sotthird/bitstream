/**
 * One QR code carries one packet:
 *   "BS" | version u8 | session u32 | totalLen u32 | blockSize u16 | seq u32 | payload
 * The payload is scrambled: runs of equal bytes would draw stripes across the code.
 */
export const HEADER_LEN = 17;
/** Largest file package a receiver agrees to rebuild. */
export const MAX_TOTAL_LEN = 50 * 1024 * 1024;
const VERSION = 2;

export interface Packet {
  session: number;
  totalLen: number;
  blockSize: number;
  seq: number;
  payload: Uint8Array;
}

/** XORs with a pseudo-random stream set by the packet number. Doing it twice undoes it. */
function scramble(bytes: Uint8Array, seq: number): Uint8Array {
  let state = (seq ^ 0x5bd1e995) >>> 0;
  let word = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (i % 4 === 0) {
      state = (state + 0x9e3779b9) >>> 0;
      word = Math.imul(state ^ (state >>> 16), 0x21f0aaad);
      word = Math.imul(word ^ (word >>> 15), 0x735a2d97);
      word ^= word >>> 15;
    }
    bytes[i]! ^= word >>> ((i % 4) * 8);
  }
  return bytes;
}

export function writePacket(p: Packet): Uint8Array {
  const out = new Uint8Array(HEADER_LEN + p.payload.length);
  const view = new DataView(out.buffer);
  out.set([0x42, 0x53, VERSION]);
  view.setUint32(3, p.session);
  view.setUint32(7, p.totalLen);
  view.setUint16(11, p.blockSize);
  view.setUint32(13, p.seq);
  out.set(p.payload, HEADER_LEN);
  scramble(out.subarray(HEADER_LEN), p.seq);
  return out;
}

/** Returns null for anything that is not one of our packets (other QR codes in view). */
export function readPacket(bytes: Uint8Array): Packet | null {
  if (bytes.length <= HEADER_LEN || bytes[0] !== 0x42 || bytes[1] !== 0x53 || bytes[2] !== VERSION) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const totalLen = view.getUint32(7);
  const blockSize = view.getUint16(11);
  const payload = bytes.subarray(HEADER_LEN);
  if (totalLen === 0 || totalLen > MAX_TOTAL_LEN || blockSize < 64 || payload.length !== blockSize) return null;
  const seq = view.getUint32(13);
  return { session: view.getUint32(3), totalLen, blockSize, seq, payload: scramble(payload.slice(), seq) };
}
