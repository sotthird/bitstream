/**
 * Fountain code: the file is split into blocks, the blocks into groups of at most
 * GROUP_MAX, and packets are dealt round-robin across the groups. Each group first
 * sends its own blocks unchanged, then random XOR mixes of them. A group of k
 * blocks is recovered from any set of packets of rank k (about k + 2 of them).
 */
export const GROUP_MAX = 256;

interface Layout {
  blocks: number;
  groups: number;
}

function layout(totalLen: number, blockSize: number): Layout {
  const blocks = Math.max(1, Math.ceil(totalLen / blockSize));
  return { blocks, groups: Math.ceil(blocks / GROUP_MAX) };
}

/** Group g holds blocks g, g + groups, g + 2*groups, ... */
function groupSize({ blocks, groups }: Layout, g: number): number {
  return Math.floor(blocks / groups) + (g < blocks % groups ? 1 : 0);
}

/** Which blocks of a group a packet mixes, as a bitmask of k bits. */
function coefficients(seq: number, k: number, esi: number): Uint32Array {
  const mask = new Uint32Array(Math.ceil(k / 32));
  if (esi < k) {
    mask[esi >>> 5] = 1 << (esi & 31);
    return mask;
  }
  // splitmix32, seeded by the packet number: both ends derive the same mix.
  let state = seq >>> 0;
  for (let i = 0; i < mask.length; i++) {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    mask[i] = z ^ (z >>> 15);
  }
  if (k % 32) mask[mask.length - 1]! &= (1 << (k % 32)) - 1;
  if (mask.every((w) => w === 0)) mask[0] = 1;
  return mask;
}

function xorInto(target: Uint8Array | Uint32Array, source: Uint8Array | Uint32Array): void {
  for (let i = 0; i < target.length; i++) target[i]! ^= source[i]!;
}

const hasBit = (mask: Uint32Array, i: number) => (mask[i >>> 5]! & (1 << (i & 31))) !== 0;

export class Encoder {
  private readonly layout: Layout;

  constructor(
    private readonly data: Uint8Array,
    readonly blockSize: number,
  ) {
    this.layout = layout(data.length, blockSize);
  }

  /** The payload of packet number seq (0, 1, 2, ...). Always blockSize bytes. */
  packet(seq: number): Uint8Array {
    const g = seq % this.layout.groups;
    const k = groupSize(this.layout, g);
    const mask = coefficients(seq, k, Math.floor(seq / this.layout.groups));
    const out = new Uint8Array(this.blockSize);
    for (let i = 0; i < k; i++) {
      if (!hasBit(mask, i)) continue;
      const start = (g + i * this.layout.groups) * this.blockSize;
      // A short last block counts as zero padded.
      const block = this.data.subarray(start, start + this.blockSize);
      for (let b = 0; b < block.length; b++) out[b]! ^= block[b]!;
    }
    return out;
  }
}

interface Row {
  mask: Uint32Array;
  data: Uint8Array;
}

/** Incremental Gaussian elimination over GF(2) for one group. */
class Group {
  /** pivots[i], when set, is a row whose lowest set bit is i. */
  readonly pivots: (Row | undefined)[];
  rank = 0;

  constructor(readonly k: number) {
    this.pivots = new Array(k);
  }

  add(row: Row): boolean {
    for (let i = 0; i < this.k; i++) {
      if (!hasBit(row.mask, i)) continue;
      const pivot = this.pivots[i];
      if (!pivot) {
        this.pivots[i] = row;
        this.rank++;
        return true;
      }
      xorInto(row.mask, pivot.mask);
      xorInto(row.data, pivot.data);
    }
    return false;
  }

  /** Once rank == k, back-substitute so that pivots[i].data is block i. */
  solve(): Uint8Array[] {
    for (let i = this.k - 1; i >= 0; i--) {
      const row = this.pivots[i]!;
      for (let j = i + 1; j < this.k; j++) {
        if (hasBit(row.mask, j)) xorInto(row.data, this.pivots[j]!.data);
      }
    }
    return this.pivots.map((row) => row!.data);
  }
}

export class Decoder {
  private readonly layout: Layout;
  private readonly groups: Group[];
  private readonly seen = new Set<number>();
  private rank = 0;

  constructor(
    readonly totalLen: number,
    readonly blockSize: number,
  ) {
    this.layout = layout(totalLen, blockSize);
    this.groups = Array.from({ length: this.layout.groups }, (_, g) => new Group(groupSize(this.layout, g)));
  }

  /** Returns true if the packet told us something new. */
  add(seq: number, payload: Uint8Array): boolean {
    if (payload.length !== this.blockSize || this.seen.has(seq)) return false;
    this.seen.add(seq);
    const g = seq % this.layout.groups;
    const group = this.groups[g]!;
    if (group.rank === group.k) return false;
    const mask = coefficients(seq, group.k, Math.floor(seq / this.layout.groups));
    const useful = group.add({ mask, data: payload.slice() });
    if (useful) this.rank++;
    return useful;
  }

  get progress(): number {
    return this.rank / this.layout.blocks;
  }

  get complete(): boolean {
    return this.rank === this.layout.blocks;
  }

  result(): Uint8Array {
    if (!this.complete) throw new Error('Not all blocks received yet');
    const out = new Uint8Array(this.layout.blocks * this.blockSize);
    this.groups.forEach((group, g) => {
      group.solve().forEach((block, i) => out.set(block, (g + i * this.layout.groups) * this.blockSize));
    });
    return out.subarray(0, this.totalLen);
  }
}
