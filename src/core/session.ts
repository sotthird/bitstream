import { Decoder, Encoder } from './fountain';
import { pack, sha256, unpack, type ReceivedFile } from './container';
import { readPacket, writePacket } from './packet';
import { LinkStats } from './stats';
import { loadRust } from './rust';

/** Sender side: a file becomes an endless numbered stream of packets. */
export async function createSender(
  name: string,
  type: string,
  bytes: Uint8Array,
  /** Fixed, or chosen from the length of the package once it is known. */
  size: number | ((packedLength: number) => number),
) {
  const data = await pack(name, type, bytes);
  const blockSize = typeof size === 'number' ? size : size(data.length);
  const session = parseInt((await sha256(data)).slice(0, 8), 16);
  await loadRust();
  const encoder = new Encoder(data, blockSize);
  return {
    packedLength: data.length,
    blocks: Math.ceil(data.length / blockSize),
    packet: (seq: number) =>
      writePacket({ session, totalLen: data.length, blockSize, seq, payload: encoder.packet(seq) }),
  };
}

/** Receiver side: feed it whatever the camera reads. */
export class Receiver {
  private decoder: Decoder | null = null;
  private key = '';
  stats = new LinkStats();

  /** Returns false if the bytes are not one of our packets. */
  accept(bytes: Uint8Array): boolean {
    const p = readPacket(bytes);
    if (!p) return false;
    const key = `${p.session}:${p.totalLen}:${p.blockSize}`;
    if (key !== this.key) {
      // A different file or setting on screen: start over.
      this.key = key;
      this.decoder = new Decoder(p.totalLen, p.blockSize);
      this.stats = new LinkStats();
    }
    this.stats.add(p.seq);
    this.decoder!.add(p.seq, p.payload);
    return true;
  }

  get progress(): number {
    return this.decoder?.progress ?? 0;
  }

  get complete(): boolean {
    return this.decoder?.complete ?? false;
  }

  get totalLen(): number {
    return this.decoder?.totalLen ?? 0;
  }

  get blockSize(): number {
    return this.decoder?.blockSize ?? 0;
  }

  /** After a pause: keep the blocks, but do not count the gap as missed codes. */
  resume(): void {
    this.stats = new LinkStats();
  }

  file(): Promise<ReceivedFile> {
    return unpack(this.decoder!.result());
  }

  reset(): void {
    this.decoder = null;
    this.key = '';
    this.stats = new LinkStats();
  }
}
