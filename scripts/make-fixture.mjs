/**
 * 生成自测/演示用 8 位灰度 PNG（无第三方依赖，Node zlib + 手写 PNG 编码）。
 *
 * 图片 240×160，刻意布置了一个「重叠补偿」场景：
 *  - P1=(60,80) 灰度 128：位于框 A(30,40)-(210,120) 与框 B(30,40)-(100,120) 的重叠区
 *  - P2=(180,80) 灰度 64：仅位于框 A
 *  若两个样点区间都填 [128,128]，则 P1 要求 kA+kB=0，P2 要求 kA=1，
 *  于是选框 A 时只有 +1 档可行，B 必须联动到 -1（例如 B 现档 2 → -1）。
 *
 * 运行：npm run fixture  →  fixtures/test-gray.png
 * 脚本会立即重新解码输出的 PNG 并校验关键像素。
 */
import { deflateSync, inflateSync } from 'node:zlib';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'fixtures', 'test-gray.png');
const W = 240;
const H = 160;

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

// 逐像素生成灰度
const px = new Uint8Array(W * H);
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    // 浅纸底 + 极淡的纵向渐变纹理
    let g = 232 - Math.round((y / H) * 10) + ((x * 7 + y * 13) % 3);
    // 左侧灰阶条带（手工测试用）
    if (x >= 8 && x <= 20 && y >= 10 && y <= 150) g = Math.round((y / 150) * 255);
    if (x >= 22 && x <= 26 && y >= 10 && y <= 150) g = 40 + ((y * 3) % 180);
    px[y * W + x] = Math.max(0, Math.min(255, g));
  }
}

function block(cx, cy, half, gray) {
  for (let y = cy - half; y <= cy + half; y += 1) {
    for (let x = cx - half; x <= cx + half; x += 1) {
      if (x >= 0 && x < W && y >= 0 && y < H) px[y * W + x] = gray;
    }
  }
}

// 场景关键点：5×5 实心块，中心像素即目标灰度
block(60, 80, 2, 128); // P1 重叠点
block(180, 80, 2, 64); // P2 A 独占点
// 额外参考块
block(120, 30, 4, 32);
block(120, 130, 4, 200);

// 组装 PNG（color type 0 = 灰度，bit depth 8，filter 0）
const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 0; // color type grayscale
ihdr[10] = 0; // compression
ihdr[11] = 0; // filter
ihdr[12] = 0; // interlace

const raw = Buffer.alloc(H * (1 + W));
for (let y = 0; y < H; y += 1) {
  raw[y * (1 + W)] = 0; // None filter
  Buffer.from(px.buffer, y * W, W).copy(raw, y * (1 + W) + 1);
}
const idat = deflateSync(raw, { level: 9 });
const png = Buffer.concat([
  signature,
  chunk('IHDR', ihdr),
  chunk('IDAT', idat),
  chunk('IEND', Buffer.alloc(0)),
]);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, png);
console.log(`已写入 ${OUT}（${W}×${H} 8-bit grayscale, ${png.length} bytes）`);

// ---- 立即回读校验：解析 chunk + inflate（本编码器只用 filter 0）----
const back = readFileSync(OUT);
if (!back.subarray(0, 8).equals(signature)) throw new Error('PNG 签名错误');
let off = 8;
let width = 0;
let height = 0;
const idatChunks = [];
while (off < back.length) {
  const len = back.readUInt32BE(off);
  const type = back.toString('ascii', off + 4, off + 8);
  const data = back.subarray(off + 8, off + 8 + len);
  if (type === 'IHDR') {
    width = data.readUInt32BE(0);
    height = data.readUInt32BE(4);
    if (data[8] !== 8 || data[9] !== 0) throw new Error('不是 8 位灰度 PNG');
  }
  if (type === 'IDAT') idatChunks.push(data);
  off += 12 + len;
}
const decoded = inflateSync(Buffer.concat(idatChunks));
const pixelAt = (x, y) => decoded[y * (1 + width) + 1 + x];
const checks = [
  ['P1(60,80)=128', pixelAt(60, 80), 128],
  ['P2(180,80)=64', pixelAt(180, 80), 64],
  ['ref(120,30)=32', pixelAt(120, 30), 32],
  ['ref(120,130)=200', pixelAt(120, 130), 200],
];
let ok = true;
for (const [name, actual, expected] of checks) {
  const pass = actual === expected;
  ok = ok && pass;
  console.log(`  ${pass ? '✓' : '✗'} ${name}，实际 ${actual}`);
}
if (width !== W || height !== H) throw new Error(`尺寸不符 ${width}×${height}`);
if (!ok) process.exit(1);
console.log('fixture 回读校验通过。');
