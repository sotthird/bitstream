import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { Decoder, Encoder } from '../src/core/fountain';
import { loadBrotli, pack, unpack } from '../src/core/container';
import { readPacket, writePacket } from '../src/core/packet';
import { eccFor, qrModules, type EccLevel } from '../src/core/qr';
import { noteLink } from '../src/core/note';
import { carryExif, worthSending, worthSendingPng } from '../src/core/photo';
import { autoSettings } from '../src/core/settings';
import { LinkStats } from '../src/core/stats';
import { loadRust } from '../src/core/rust';
import { createSender, Receiver } from '../src/core/session';

await loadRust(readFileSync(new URL('../src/core/bitstream_core.wasm', import.meta.url)));

/** Deterministic pseudo-random numbers, so failures reproduce. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bytes(n: number, seed = 1): Uint8Array {
  const r = random(seed);
  return Uint8Array.from({ length: n }, () => r() * 256);
}

/** Drops `loss` of the packets; returns packets received per block needed. */
function transfer(size: number, blockSize: number, loss: number, start = 0): number {
  const data = bytes(size);
  const encoder = new Encoder(data, blockSize);
  const decoder = new Decoder(size, blockSize);
  const r = random(7);
  let received = 0;
  for (let seq = start; !decoder.complete; seq++) {
    if (seq - start > 100_000) throw new Error('did not converge');
    if (r() < loss) continue;
    received++;
    decoder.add(seq, encoder.packet(seq));
  }
  expect(Buffer.from(decoder.result()).equals(Buffer.from(data))).toBe(true);
  return received / Math.ceil(size / blockSize);
}

describe('fountain code', () => {
  it('handles tiny inputs', () => {
    for (const size of [1, 99, 100, 101, 250]) transfer(size, 100, 0.5);
  });

  it('needs exactly the blocks when nothing is lost', () => {
    expect(transfer(100_000, 500, 0)).toBe(1);
  });

  it('stays under 15% extra with 20% loss', () => {
    expect(transfer(1_000_000, 900, 0.2)).toBeLessThan(1.15);
  });

  it('stays under 15% extra for a receiver that joins late', () => {
    expect(transfer(1_000_000, 900, 0.2, 5000)).toBeLessThan(1.15);
  });

  it('rebuilds 5 MB', () => {
    expect(transfer(5_000_000, 900, 0.2)).toBeLessThan(1.15);
  }, 60_000);

  it('ignores duplicates', () => {
    const decoder = new Decoder(1000, 100);
    const packet = new Encoder(bytes(1000), 100).packet(0);
    expect(decoder.add(0, packet)).toBe(true);
    expect(decoder.add(0, packet)).toBe(false);
    expect(decoder.progress).toBeCloseTo(0.1);
  });
});

describe('packet', () => {
  const packet = { session: 0xdeadbeef, totalLen: 1000, blockSize: 100, seq: 42, payload: bytes(100) };

  it('round trips', () => {
    expect(readPacket(writePacket(packet))).toEqual(packet);
  });

  it('leaves no long runs of equal bytes in an empty payload', () => {
    const sent = writePacket({ ...packet, payload: new Uint8Array(100) }).subarray(17);
    expect(new Set(sent).size).toBeGreaterThan(50);
  });

  it('rejects foreign and truncated codes', () => {
    expect(readPacket(new TextEncoder().encode('https://example.com/a/long/address'))).toBeNull();
    expect(readPacket(writePacket(packet).subarray(0, 60))).toBeNull();
    expect(readPacket(writePacket({ ...packet, totalLen: 0xffffffff }))).toBeNull();
  });
});

// In the browser the module fetches its own .wasm; here it is handed over.
await loadBrotli(readFileSync(createRequire(import.meta.url).resolve('brotli-wasm').replace('index.node.js', 'pkg.web/brotli_wasm_bg.wasm')));

describe('link measurements', () => {
  it('works out what was missed from the packet numbers', () => {
    const stats = new LinkStats();
    // Numbers 10 to 19 were shown: all five even ones read, one odd one, one repeat.
    for (const seq of [10, 12, 14, 16, 18, 19, 19]) stats.add(seq);
    expect(stats.shown).toBe(10);
    expect(stats.caught).toBeCloseTo(0.6);
    expect(stats.caughtOn(0)).toBe(1);
    expect(stats.caughtOn(1)).toBeCloseTo(0.2);
    expect(stats.readsPerCode).toBeCloseTo(7 / 6);
  });
});

describe('smaller photo copies', () => {
  const segment = (marker: number, body: number[]) => [0xff, marker, 0, body.length + 2, ...body];
  const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const picture = [0xff, 0xda, 1, 2, 3, 0xff, 0xd9];
  /** An Exif segment with the orientation "turned a quarter" and a second directory. */
  const exif = (little: boolean) => {
    const n = (value: number, length: number) => {
      const bytes = Array.from({ length }, (_, i) => (value >>> (8 * i)) & 255);
      return little ? bytes : bytes.reverse();
    };
    return segment(0xe1, [
      ...text('Exif\0\0'), ...text(little ? 'II' : 'MM'), ...n(42, 2), ...n(8, 4),
      ...n(1, 2), ...n(0x0112, 2), ...n(3, 2), ...n(1, 4), ...n(6, 2), 0, 0, ...n(26, 4),
    ]);
  };
  const jfif = segment(0xe0, text('JFIF\0'));
  const copy = Uint8Array.from([0xff, 0xd8, ...jfif, ...picture]);

  it.each([true, false])('keeps the details, upright and without the old preview (little endian: %s)', (little) => {
    const original = Uint8Array.from([0xff, 0xd8, ...jfif, ...exif(little), ...picture]);
    const expected = exif(little);
    expected[little ? 28 : 29] = 1; // orientation
    expected.fill(0, -4); // the link to the second directory
    expect([...carryExif(original, copy)]).toEqual([0xff, 0xd8, ...expected, ...picture]);
    expect([...original.subarray(2 + jfif.length, -picture.length)]).toEqual(exif(little));
  });

  it('leaves the copy as it is when there are no usable details', () => {
    const broken = segment(0xe1, [...text('Exif\0\0'), ...text('II'), 42, 0, 255, 255, 0, 0]);
    for (const original of [[0xff, 0xd8, ...picture], [0xff, 0xd8, ...broken, ...picture]]) {
      expect(carryExif(Uint8Array.from(original), copy)).toEqual(copy);
    }
  });

  it('wants at least 30% saved', () => {
    expect(worthSending(1000, 700)).toBe(true);
    expect(worthSending(1000, 701)).toBe(false);
  });

  it('wants at least 5% saved on a PNG, which loses nothing', () => {
    expect(worthSendingPng(1000, 950)).toBe(true);
    expect(worthSendingPng(1000, 951)).toBe(false);
  });
});

describe('pasted notes', () => {
  it('offers to open web addresses only', () => {
    expect(noteLink(' https://example.com/a?b=1 \n')).toBe('https://example.com/a?b=1');
    for (const text of ['javascript:alert(1)', 'data:text/html,hi', 'see https://example.com', 'hello', '']) {
      expect(noteLink(text)).toBeNull();
    }
  });
});

describe('automatic settings', () => {
  it('uses one still code for a tiny package and gets denser with size', () => {
    expect(autoSettings(10)).toMatchObject({ count: 1, block: 64 });
    expect(autoSettings(187)).toMatchObject({ count: 1, block: 187 });
    expect(autoSettings(1_000)).toMatchObject({ count: 1, block: 500 });
    expect(autoSettings(100_000)).toMatchObject({ count: 1, block: 1493 });
    expect(autoSettings(1_000_000)).toEqual({ count: 2, block: 2899, fps: 17 });
  });

  it('delivers a tiny file in a single code', async () => {
    const sender = await createSender('a.txt', 'text/plain', new TextEncoder().encode('hi'), (n) => autoSettings(n).block);
    expect(sender.blocks).toBe(1);
    const receiver = new Receiver();
    receiver.accept(sender.packet(0));
    expect(receiver.complete).toBe(true);
  });
});

describe('file package', () => {
  it('compresses text and restores it', async () => {
    const text = new TextEncoder().encode('hello '.repeat(1000));
    const data = await pack('a/b.txt', 'text/plain', text);
    expect(data.length).toBeLessThan(500);
    const file = await unpack(data);
    expect(file.name).toBe('a_b.txt');
    expect(file.bytes).toEqual(text);
  });

  it('leaves incompressible and empty files as they are', async () => {
    for (const original of [bytes(20_000), new Uint8Array(0)]) {
      const data = await pack('x.bin', '', original);
      expect(data.length).toBeLessThan(original.length + 200);
      expect((await unpack(data)).bytes).toEqual(original);
    }
  });

  it('refuses a damaged file', async () => {
    const data = await pack('x.bin', '', bytes(500));
    data[data.length - 1]! ^= 1;
    await expect(unpack(data)).rejects.toThrow('Fingerprint');
  });
});

describe('through real QR codes', () => {
  const require = createRequire(import.meta.url);
  const wasm = readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm'));
  prepareZXingModule({ overrides: { wasmBinary: wasm.buffer as ArrayBuffer } });

  async function scan(packet: Uint8Array): Promise<Uint8Array> {
    const { size, dark } = qrModules(packet);
    const scale = 4;
    const width = (size + 8) * scale;
    const data = new Uint8ClampedArray(width * width * 4).fill(255);
    for (let y = 0; y < size * scale; y++) {
      for (let x = 0; x < size * scale; x++) {
        if (!dark(Math.floor(y / scale), Math.floor(x / scale))) continue;
        const at = ((y + 4 * scale) * width + x + 4 * scale) * 4;
        data.fill(0, at, at + 3);
      }
    }
    const results = await readBarcodes({ data, width, height: width } as ImageData, { formats: ['QRCode'] });
    expect(results).toHaveLength(1);
    return results[0]!.bytes;
  }

  /** Decodes a code with a white square over `share` of its area, away from the corners. */
  async function scanDamaged(packet: Uint8Array, level: EccLevel, share: number) {
    const { size, dark } = qrModules(packet, level);
    const hole = Math.round(size * Math.sqrt(share));
    const from = Math.floor((size - hole) / 2);
    const scale = 4;
    const width = (size + 8) * scale;
    const data = new Uint8ClampedArray(width * width * 4).fill(255);
    for (let y = 0; y < size * scale; y++) {
      for (let x = 0; x < size * scale; x++) {
        const row = Math.floor(y / scale), col = Math.floor(x / scale);
        const covered = row >= from && row < from + hole && col >= from && col < from + hole;
        if (covered || !dark(row, col)) continue;
        const at = ((y + 4 * scale) * width + x + 4 * scale) * 4;
        data.fill(0, at, at + 3);
      }
    }
    const results = await readBarcodes({ data, width, height: width } as ImageData, { formats: ['QRCode'] });
    return results[0]?.bytes;
  }

  it('survives a covered patch at the stronger levels', async () => {
    expect([eccFor(500), eccFor(1500), eccFor(2900)]).toEqual(['Q', 'M', 'L']);
    for (const [length, level, share] of [[617, 'Q', 0.15], [1500, 'M', 0.08]] as const) {
      const packet = bytes(length, 5);
      expect(await scanDamaged(packet, level, share)).toEqual(packet);
      expect(await scanDamaged(packet, 'L', share)).toBeUndefined();
    }
  });

  it.each([200, 900, 1500, 2900])('transfers a file with %i-byte blocks', async (blockSize) => {
    const original = bytes(6000, 3);
    const sender = await createSender('photo.jpg', 'image/jpeg', original, blockSize);
    const receiver = new Receiver();
    for (let seq = 0; !receiver.complete; seq++) {
      if (seq % 4 === 1) continue; // lost frame
      expect(receiver.accept(await scan(sender.packet(seq)))).toBe(true);
    }
    const file = await receiver.file();
    expect(file.name).toBe('photo.jpg');
    expect(file.bytes).toEqual(original);
  }, 60_000);
});
