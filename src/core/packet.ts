/**
 * One QR code carries one packet:
 *   "BS" | version u8 | session u32 | totalLen u32 | blockSize u16 | seq u32 | payload
 */
export const HEADER_LEN = 17;
/** Largest file package a receiver agrees to rebuild. */
export const MAX_TOTAL_LEN = 50 * 1024 * 1024;
const VERSION = 1;

export interface Packet {
  session: number;
  totalLen: number;
  blockSize: number;
  seq: number;
  payload: Uint8Array;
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
  return { session: view.getUint32(3), totalLen, blockSize, seq: view.getUint32(13), payload };
}
