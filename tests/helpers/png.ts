import { deflateSync } from 'node:zlib';

/** A small RGB PNG made on the spot: pixels in rows from the top. */
export function png(w: number, h: number, pixels: number[][]): Uint8Array {
  const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const u32 = (v: number) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const chunk = (type: string, data: ArrayLike<number>) => {
    const body = Uint8Array.from([...type].map((c) => c.charCodeAt(0)).concat(Array.from(data)));
    return [...u32(data.length), ...body, ...u32(crc(body))];
  };
  const raw: number[] = [];
  for (let y = 0; y < h; y++) raw.push(0, ...pixels.slice(y * w, (y + 1) * w).flat());
  return Uint8Array.from([
    137, 80, 78, 71, 13, 10, 26, 10,
    ...chunk('IHDR', [...u32(w), ...u32(h), 8, 2, 0, 0, 0]),
    ...chunk('IDAT', deflateSync(Uint8Array.from(raw))),
    ...chunk('IEND', []),
  ]);
}
