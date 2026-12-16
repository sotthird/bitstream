/** Optimises one PNG off the main thread: it can take seconds. See rust/png/. */
interface Exports {
  memory: WebAssembly.Memory;
  png_alloc(len: number): number;
  png_optimize(ptr: number, len: number): number;
  png_output(): number;
}

async function optimize(png: Uint8Array): Promise<Uint8Array<ArrayBuffer> | null> {
  const bytes = await (await fetch(new URL('../core/bitstream_png.wasm', import.meta.url))).arrayBuffer();
  const wasm = (await WebAssembly.instantiate(bytes, {})).instance.exports as unknown as Exports;
  const ptr = wasm.png_alloc(png.length);
  // Allocating can grow the memory, so each view is made after the call before it.
  new Uint8Array(wasm.memory.buffer, ptr, png.length).set(png);
  const length = wasm.png_optimize(ptr, png.length);
  return length ? new Uint8Array(wasm.memory.buffer, wasm.png_output(), length).slice() : null;
}

onmessage = async ({ data }: MessageEvent<Uint8Array>) => {
  const out = await optimize(data).catch(() => null);
  postMessage(out, { transfer: out ? [out.buffer] : [] });
};
