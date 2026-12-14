/** Reads the QR codes in one camera frame. Several of these run side by side. */
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

export type ScanReply = { codes: Uint8Array[] } | { error: string };

// Serve the decoder from this site, not the library's default CDN, so it works offline.
prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });

onmessage = async ({ data }: MessageEvent<ImageData>) => {
  try {
    const results = await readBarcodes(data, {
      formats: ['QRCode'],
      maxNumberOfSymbols: 2,
      // Screen codes are upright, high contrast and large: skip the slow extra passes.
      tryHarder: false,
      tryRotate: false,
      tryInvert: false,
      tryDownscale: false,
    });
    postMessage({ codes: results.map((r) => r.bytes) } satisfies ScanReply);
  } catch (error) {
    postMessage({ error: (error as Error).message } satisfies ScanReply);
  }
};
