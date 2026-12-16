/**
 * The core written in Rust (see rust/), compiled to WebAssembly.
 * After changing them, run `npm run build:wasm`.
 */
interface Exports {
  memory: WebAssembly.Memory;
  bs_alloc(len: number): number;
  bs_free(ptr: number, len: number): void;
  qr_encode(ptr: number, len: number, level: number): number;
  qr_cells(): number;
  bs_output(): number;
  pack(name: number, nameLen: number, type: number, typeLen: number, data: number, dataLen: number): number;
  unpack(ptr: number, len: number): number;
  packet_write(session: number, totalLen: number, blockSize: number, seq: number, ptr: number, len: number): number;
  packet_read(ptr: number, len: number): number;
  decoder_new(totalLen: number, blockSize: number): number;
  decoder_add(decoder: number, seq: number, ptr: number, len: number): number;
  decoder_rank(decoder: number): number;
  decoder_result(decoder: number): number;
  decoder_free(decoder: number): void;
  fountain_packet(data: number, dataLen: number, seq: number, out: number, blockSize: number): void;
}

let wasm: Exports | undefined;
let loading: Promise<void> | undefined;

/** Loads the module once. Tests pass the .wasm bytes; browsers fetch it themselves. */
export function loadRust(source?: Uint8Array<ArrayBuffer>): Promise<void> {
  return (loading ??= (async () => {
    const bytes = source ?? (await (await fetch(new URL('./bitstream_core.wasm', import.meta.url))).arrayBuffer());
    wasm = (await WebAssembly.instantiate(bytes, {})).instance.exports as unknown as Exports;
  })());
}

function exports(): Exports {
  if (!wasm) throw new Error('loadRust() has not finished');
  return wasm;
}

/** Copies bytes into the module's memory; give them back with bs_free. */
function copyIn(bytes: Uint8Array): number {
  const { bs_alloc, memory } = exports();
  const ptr = bs_alloc(bytes.length);
  // Allocating can grow the memory, so the view is made afterwards.
  new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
  return ptr;
}

/** One byte per module of a QR code, 1 for dark. Level: 0 is L, 1 is M, 2 is Q. */
export function qrEncode(bytes: Uint8Array, level: number): { size: number; cells: Uint8Array<ArrayBuffer> } {
  const { qr_encode, qr_cells, bs_free, memory } = exports();
  const ptr = copyIn(bytes);
  const size = qr_encode(ptr, bytes.length, level);
  bs_free(ptr, bytes.length);
  if (!size) throw new Error('Too much data for one QR code');
  return { size, cells: new Uint8Array(memory.buffer, qr_cells(), size * size).slice() };
}

/** Frees the copy of a file once nothing can ask for its packets any more. */
const discarded = new FinalizationRegistry<{ ptr: number; len: number }>(({ ptr, len }) => exports().bs_free(ptr, len));

/** Returns the fountain packet maker for one file, which is copied in only once. */
export function fountainPackets(data: Uint8Array, blockSize: number): (seq: number) => Uint8Array {
  const file = { ptr: copyIn(data), len: data.length };
  const out = exports().bs_alloc(blockSize);
  const make = (seq: number) => {
    const { fountain_packet, memory } = exports();
    fountain_packet(file.ptr, file.len, seq, out, blockSize);
    return new Uint8Array(memory.buffer, out, blockSize).slice();
  };
  discarded.register(make, file);
  discarded.register(make, { ptr: out, len: blockSize });
  return make;
}

/** Calls a function of the core with copies of `inputs` as (pointer, length) pairs. */
function withBytes<T>(inputs: Uint8Array[], call: (...args: number[]) => T): T {
  const copies = inputs.map((bytes) => [copyIn(bytes), bytes.length] as const);
  try {
    return call(...copies.flat());
  } finally {
    for (const [ptr, len] of copies) exports().bs_free(ptr, len);
  }
}

/** A copy of the bytes the last call made. */
function output(length: number): Uint8Array<ArrayBuffer> {
  const { bs_output, memory } = exports();
  return new Uint8Array(memory.buffer, bs_output(), length).slice();
}

const utf8 = new TextEncoder();

export function packBytes(name: string, type: string, bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return output(withBytes([utf8.encode(name), utf8.encode(type), bytes], (...a) => exports().pack(a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!)));
}

export function unpackBytes(data: Uint8Array): { name: string; type: string; bytes: Uint8Array<ArrayBuffer> } {
  const length = withBytes([data], (ptr, len) => exports().unpack(ptr!, len!));
  if (length === -2) throw new Error('Could not decompress the file');
  if (length < 0) throw new Error('Fingerprint check failed: the file arrived damaged');
  const out = output(length);
  const metaLen = new DataView(out.buffer).getUint32(0);
  const meta = JSON.parse(new TextDecoder().decode(out.subarray(4, 4 + metaLen))) as { name: string; type: string };
  return { ...meta, bytes: out.slice(4 + metaLen) };
}

export function writePacketBytes(session: number, totalLen: number, blockSize: number, seq: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  return output(withBytes([payload], (ptr, len) => exports().packet_write(session, totalLen, blockSize, seq, ptr!, len!)));
}

/** The four header numbers and the unscrambled payload, or null for a foreign code. */
export function readPacketBytes(bytes: Uint8Array) {
  const length = withBytes([bytes], (ptr, len) => exports().packet_read(ptr!, len!));
  if (!length) return null;
  const out = output(length);
  const view = new DataView(out.buffer);
  const [session, totalLen, blockSize, seq] = [0, 4, 8, 12].map((at) => view.getUint32(at)) as [number, number, number, number];
  return { session, totalLen, blockSize, seq, payload: out.slice(16) };
}

const decoders = new FinalizationRegistry<number>((ptr) => exports().decoder_free(ptr));

/** A fountain decoder living in the core. */
export function fountainDecoder(totalLen: number, blockSize: number) {
  const ptr = exports().decoder_new(totalLen, blockSize);
  const decoder = {
    add: (seq: number, payload: Uint8Array) => withBytes([payload], (p, len) => exports().decoder_add(ptr, seq, p!, len!)) === 1,
    rank: () => exports().decoder_rank(ptr),
    result: () => {
      const length = exports().decoder_result(ptr);
      if (length < 0) throw new Error('Not all blocks received yet');
      return output(length);
    },
  };
  decoders.register(decoder, ptr);
  return decoder;
}
