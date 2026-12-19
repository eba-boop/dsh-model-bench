/** 只依赖 node:zlib 的最小 PNG 编码器，用于真实视觉探针（左红右蓝 + 白色方块）。 */
import { deflateSync } from 'node:zlib';

const TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i++) crc = (crc >>> 8) ^ TABLE[(crc ^ buffer[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** pixel(x, y) 返回 [r,g,b]；输出 8bit RGB、非隔行的 PNG。 */
export function encodePng(width, height, pixel) {
  const bytes = Buffer.alloc(height * (1 + width * 3));
  let at = 0;
  for (let y = 0; y < height; y++) {
    bytes[at++] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      bytes[at++] = r & 0xff; bytes[at++] = g & 0xff; bytes[at++] = b & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(bytes, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 64x64：左半纯红、右半纯蓝、正中 12x12 白色方块。三要素都可被语言描述。 */
export function probePng() {
  const width = 64, height = 64;
  return encodePng(width, height, (x, y) => {
    if (x >= 26 && x < 38 && y >= 26 && y < 38) return [255, 255, 255];
    return x < 32 ? [214, 40, 40] : [21, 101, 192];
  });
}
