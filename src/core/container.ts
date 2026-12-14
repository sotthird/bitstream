// The web build of the package: its default entry needs extra bundler support.
import initBrotli, {
  BrotliStreamResultCode,
  compress,
  DecompressStream,
} from '../../node_modules/brotli-wasm/pkg.web/brotli_wasm.js';

/** The file package that travels: metaLen u32 | metadata JSON | body (maybe Brotli compressed). */
interface Meta {
  name: string;
  type: string;
  size: number;
  sha256: string;
  brotli: boolean;
}

export interface ReceivedFile {
  name: string;
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

let brotliReady: ReturnType<typeof initBrotli> | undefined;

/** Loads the compressor once. Tests pass the .wasm bytes; browsers fetch it themselves. */
export function loadBrotli(source?: BufferSource) {
  return (brotliReady ??= initBrotli(source));
}

/** 9 is about 12% smaller than gzip; 11 takes longer than the transfer time it saves. */
const QUALITY = 9;

/** Stops at `size` bytes of output, so a bad package cannot fill the memory. */
function decompress(body: Uint8Array, size: number): Uint8Array<ArrayBuffer> {
  const result = new DecompressStream().decompress(body, size);
  if (result.code !== BrotliStreamResultCode.ResultSuccess) throw new Error('Could not decompress the file');
  return new Uint8Array(result.buf);
}

export async function pack(name: string, type: string, bytes: Uint8Array): Promise<Uint8Array> {
  await loadBrotli();
  const compressed = compress(bytes, { quality: QUALITY });
  // Already compressed formats (photos, video, archives) travel as they are.
  const brotli = compressed.length < bytes.length;
  const body = brotli ? compressed : bytes;
  const meta: Meta = { name, type, size: bytes.length, sha256: await sha256(bytes), brotli };
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(4 + metaBytes.length + body.length);
  new DataView(out.buffer).setUint32(0, metaBytes.length);
  out.set(metaBytes, 4);
  out.set(body, 4 + metaBytes.length);
  return out;
}

export async function unpack(data: Uint8Array): Promise<ReceivedFile> {
  const metaLen = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0);
  const meta = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + metaLen))) as Meta;
  const body = data.subarray(4 + metaLen);
  if (meta.brotli) await loadBrotli();
  const bytes = meta.brotli ? decompress(body, meta.size) : new Uint8Array(body);
  if (bytes.length !== meta.size || (await sha256(bytes)) !== meta.sha256) {
    throw new Error('Fingerprint check failed: the file arrived damaged');
  }
  const name = String(meta.name).replace(/[/\\\x00-\x1f]/g, '_') || 'file';
  return { name, type: String(meta.type), bytes };
}
