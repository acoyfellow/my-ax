const ICON_PALETTES: readonly [[number, number, number], [number, number, number]][] = [
  [[246, 130, 31], [234, 88, 12]],
  [[14, 165, 233], [37, 99, 235]],
  [[16, 185, 129], [5, 150, 105]],
  [[139, 92, 246], [109, 40, 217]],
  [[236, 72, 153], [190, 24, 93]],
  [[245, 158, 11], [217, 119, 6]],
];

const GLYPHS: Record<string, readonly string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10111", "10001", "10001", "01110"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "0": ["01110", "10011", "10101", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function u32be(value: number): Uint8Array {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const crcInput = new Uint8Array(4 + data.length);
  crcInput.set(typeBytes, 0);
  crcInput.set(data, 4);
  const out = new Uint8Array(12 + data.length);
  out.set(u32be(data.length), 0);
  out.set(typeBytes, 4);
  out.set(data, 8);
  out.set(u32be(crc32(crcInput)), 8 + data.length);
  return out;
}

function zlibStored(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  let offset = 0;
  while (offset < raw.length || (raw.length === 0 && pos === 2)) {
    const len = Math.min(maxBlock, raw.length - offset);
    const isLast = offset + len >= raw.length ? 1 : 0;
    const nlen = (~len) & 0xffff;
    out[pos++] = isLast;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(offset, offset + len), pos);
    pos += len;
    offset += len;
    if (raw.length === 0) break;
  }
  out.set(u32be(adler32(raw)), pos);
  return out;
}

function paletteRgbFor(id: string): readonly [[number, number, number], [number, number, number]] {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = ((hash * 31) + id.charCodeAt(i)) | 0;
  return ICON_PALETTES[Math.abs(hash) % ICON_PALETTES.length];
}

function monogramChars(title: string): string {
  const words = title.trim().match(/[A-Za-z0-9]+/g) ?? [];
  const first = words[0];
  const second = words[1];
  if (first && second) return `${first[0]}${second[0]}`.toUpperCase();
  if (first) return first.slice(0, 2).toUpperCase();
  return "AX";
}

export function renderMonogramIconPng(id: string, title: string, size = 180): Uint8Array {
  const clampedSize = Math.max(64, Math.min(256, Math.round(size)));
  const [start, end] = paletteRgbFor(id);
  const chars = monogramChars(title).split("").map((ch) => GLYPHS[ch] ?? GLYPHS.A);
  const scale = Math.max(4, Math.round(clampedSize / 20));
  const glyphW = 5 * scale;
  const glyphH = 7 * scale;
  const gap = Math.round(scale * 1.4);
  const totalW = chars.length * glyphW + (chars.length - 1) * gap;
  const originX = Math.floor((clampedSize - totalW) / 2);
  const originY = Math.floor((clampedSize - glyphH) / 2);

  const rowStride = 1 + clampedSize * 4;
  const raw = new Uint8Array(rowStride * clampedSize);
  const denom = Math.max(1, (clampedSize - 1) * 2);

  for (let y = 0; y < clampedSize; y++) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0;
    for (let x = 0; x < clampedSize; x++) {
      const t = (x + y) / denom;
      let r = Math.round(start[0] + (end[0] - start[0]) * t);
      let g = Math.round(start[1] + (end[1] - start[1]) * t);
      let b = Math.round(start[2] + (end[2] - start[2]) * t);

      const relY = y - originY;
      if (relY >= 0 && relY < glyphH) {
        const gy = Math.floor(relY / scale);
        for (let ci = 0; ci < chars.length; ci++) {
          const relX = x - (originX + ci * (glyphW + gap));
          if (relX >= 0 && relX < glyphW) {
            const gx = Math.floor(relX / scale);
            if (chars[ci][gy]?.[gx] === "1") {
              r = 255;
              g = 255;
              b = 255;
            }
            break;
          }
        }
      }

      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const ihdr = new Uint8Array(13);
  ihdr.set(u32be(clampedSize), 0);
  ihdr.set(u32be(clampedSize), 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = pngChunk("IHDR", ihdr);
  const idatChunk = pngChunk("IDAT", zlibStored(raw));
  const iendChunk = pngChunk("IEND", new Uint8Array(0));

  const png = new Uint8Array(signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length);
  let cursor = 0;
  png.set(signature, cursor); cursor += signature.length;
  png.set(ihdrChunk, cursor); cursor += ihdrChunk.length;
  png.set(idatChunk, cursor); cursor += idatChunk.length;
  png.set(iendChunk, cursor);
  return png;
}
