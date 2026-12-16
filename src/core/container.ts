/** Packing a file for transfer and checking it on arrival: rust/src/container.rs. */
import { loadRust, packBytes, unpackBytes } from './rust';

export interface ReceivedFile {
  name: string;
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function pack(name: string, type: string, bytes: Uint8Array): Promise<Uint8Array> {
  await loadRust();
  return packBytes(name, type, bytes);
}

export async function unpack(data: Uint8Array): Promise<ReceivedFile> {
  await loadRust();
  return unpackBytes(data);
}
