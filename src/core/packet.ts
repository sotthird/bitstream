import { readPacketBytes, writePacketBytes } from './rust';

/**
 * One QR code carries one packet, laid out in rust/src/packet.rs. Reading and writing
 * need loadRust() first.
 */
/** Largest file package a receiver agrees to rebuild. Must match the Rust. */
export const MAX_TOTAL_LEN = 50 * 1024 * 1024;

export interface Packet {
  session: number;
  totalLen: number;
  blockSize: number;
  seq: number;
  payload: Uint8Array;
}

export function writePacket(p: Packet): Uint8Array {
  return writePacketBytes(p.session, p.totalLen, p.blockSize, p.seq, p.payload);
}

/** Returns null for anything that is not one of our packets (other QR codes in view). */
export function readPacket(bytes: Uint8Array): Packet | null {
  return readPacketBytes(bytes);
}
