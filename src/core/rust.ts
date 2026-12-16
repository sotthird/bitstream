/**
 * The parts written in Rust (see rust/), compiled to WebAssembly.
 * After changing them, run `npm run build:wasm`.
 */
interface Exports {
  memory: WebAssembly.Memory;
  bs_alloc(len: number): number;
  bs_free(ptr: number, len: number): void;
  qr_encode(ptr: number, len: number, level: number): number;
  qr_cells(): number;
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
