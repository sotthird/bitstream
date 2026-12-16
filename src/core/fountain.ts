/** The fountain code, which is rust/src/fountain.rs. Both classes need loadRust() first. */
import { fountainDecoder, fountainPackets } from './rust';

export class Encoder {
  /** The payload of packet number seq (0, 1, 2, ...). Always blockSize bytes. */
  readonly packet: (seq: number) => Uint8Array;

  constructor(data: Uint8Array, blockSize: number) {
    this.packet = fountainPackets(data, blockSize);
  }
}

export class Decoder {
  private readonly core: ReturnType<typeof fountainDecoder>;
  private readonly blocks: number;
  private rank = 0;

  constructor(
    readonly totalLen: number,
    readonly blockSize: number,
  ) {
    this.core = fountainDecoder(totalLen, blockSize);
    this.blocks = Math.max(1, Math.ceil(totalLen / blockSize));
  }

  /** Returns true if the packet told us something new. */
  add(seq: number, payload: Uint8Array): boolean {
    const useful = this.core.add(seq, payload);
    if (useful) this.rank = this.core.rank();
    return useful;
  }

  get progress(): number {
    return this.rank / this.blocks;
  }

  get complete(): boolean {
    return this.rank === this.blocks;
  }

  result(): Uint8Array {
    return this.core.result();
  }
}
