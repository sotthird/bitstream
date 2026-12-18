/** Reads the QR codes in one camera frame. Several of these run side by side. */
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

type Point = { x: number; y: number };
/** `outlines` are the corners of each code found, in the frame's pixels. */
export type ScanReply = { codes: Uint8Array[]; outlines: Point[][]; rescued: boolean; ms: number } | { error: string };

// Serve the decoder from this site, not the library's default CDN, so it works offline.
prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });

function scan(image: ImageData, thorough: boolean) {
  return readBarcodes(image, {
    formats: ['QRCode'],
    maxNumberOfSymbols: 2,
    tryHarder: thorough,
    tryRotate: thorough,
    tryDownscale: thorough,
    tryInvert: false,
  });
}

onmessage = async ({ data }: MessageEvent<ImageData>) => {
  try {
    const began = performance.now();
    // Screen codes are upright, high contrast and large, so the quick pass usually does.
    let results = await scan(data, false);
    let rescued = false;
    if (!results.length) {
      results = await scan(data, true);
      rescued = results.length > 0;
    }
    const outlines = results.map(({ position: p }) => [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft]);
    postMessage({ codes: results.map((r) => r.bytes), outlines, rescued, ms: performance.now() - began } satisfies ScanReply);
  } catch (error) {
    postMessage({ error: (error as Error).message } satisfies ScanReply);
  }
};
