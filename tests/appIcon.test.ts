import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

/**
 * 安卓启动图标静态回归。
 *
 * 覆盖点（#44）：
 * 1. 各密度 legacy 图标 / 圆形图标 / 自适应前景都存在，且像素尺寸符合 Android 密度规范；
 * 2. 文件确实是有效 PNG，色彩类型与位深符合预期；
 * 3. 自适应前景图案落在 66dp 安全区内（圆形/圆角裁切不会切掉主体），
 *    且安全区内的有效像素足够多，避免出现「几乎全透明」的空图标；
 * 4. legacy 圆形图标确实是圆形内容：四角透明、中心不透明。
 *
 * 这些断言只看像素，不绑定具体画法；换图标只要仍满足规范就能通过。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resDir = path.join(root, 'android', 'app', 'src', 'main', 'res');

/** 密度 → legacy 启动图标边长（px）。 */
const LEGACY_SIZES: Record<string, number> = {
  'mipmap-mdpi': 48,
  'mipmap-hdpi': 72,
  'mipmap-xhdpi': 96,
  'mipmap-xxhdpi': 144,
  'mipmap-xxxhdpi': 192,
};

/** 密度 → 自适应前景边长（px），固定 108dp 基准：108×密度倍数。 */
const FOREGROUND_SIZES: Record<string, number> = {
  'mipmap-mdpi': 108,
  'mipmap-hdpi': 162,
  'mipmap-xhdpi': 216,
  'mipmap-xxhdpi': 324,
  'mipmap-xxxhdpi': 432,
};

interface DecodedPng {
  width: number;
  height: number;
  colorType: number;
  bitDepth: number;
  /** 直通（非预乘）RGBA，每通道 0–255。 */
  pixels: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readChunks(buffer: Buffer) {
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    assert.equal(buffer[i], PNG_SIGNATURE[i], '不是 PNG 文件（签名不匹配）');
  }
  const chunks: { type: string; data: Buffer }[] = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    chunks.push({ type, data });
    offset += 12 + length;
    if (type === 'IEND') break;
  }
  return chunks;
}

/** 最小 PNG 解码器：支持 8 位、颜色类型 0/2/4/6、非隔行（本仓库图标都是这几类）。 */
function decodePng(file: string): DecodedPng {
  const buffer = readFileSync(file);
  const chunks = readChunks(buffer);
  const ihdr = chunks.find(chunk => chunk.type === 'IHDR');
  assert.ok(ihdr, `${file} 缺少 IHDR 块`);
  const width = ihdr.data.readUInt32BE(0);
  const height = ihdr.data.readUInt32BE(4);
  const bitDepth = ihdr.data[8];
  const colorType = ihdr.data[9];
  const interlace = ihdr.data[12];
  assert.equal(bitDepth, 8, `${file} 位深应为 8`);
  assert.equal(interlace, 0, `${file} 不应使用隔行扫描`);

  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType as 0 | 2 | 4 | 6];
  assert.ok(channels, `${file} 颜色类型 ${colorType} 不受支持`);

  const idat = Buffer.concat(chunks.filter(chunk => chunk.type === 'IDAT').map(chunk => chunk.data));
  const raw = inflateSync(idat);
  const stride = width * channels;
  const bpp = channels;
  const out = new Uint8Array(width * height * 4);
  const previous = new Uint8Array(stride);
  const current = new Uint8Array(stride);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    raw.copy(current, 0, rowStart + 1, rowStart + 1 + stride);
    unfilter(filter, current, previous, bpp, stride);
    for (let x = 0; x < width; x += 1) {
      const s = x * channels;
      const d = (y * width + x) * 4;
      if (channels === 4) {
        out[d] = current[s];
        out[d + 1] = current[s + 1];
        out[d + 2] = current[s + 2];
        out[d + 3] = current[s + 3];
      } else if (channels === 3) {
        out[d] = current[s];
        out[d + 1] = current[s + 1];
        out[d + 2] = current[s + 2];
        out[d + 3] = 255;
      } else if (channels === 2) {
        out[d] = out[d + 1] = out[d + 2] = current[s];
        out[d + 3] = current[s + 1];
      } else {
        out[d] = out[d + 1] = out[d + 2] = current[s];
        out[d + 3] = 255;
      }
    }
    previous.set(current);
  }
  return { width, height, colorType, bitDepth, pixels: out };
}

function unfilter(filter: number, row: Uint8Array, previous: Uint8Array, bpp: number, stride: number) {
  switch (filter) {
    case 0:
      return;
    case 1:
      for (let i = bpp; i < stride; i += 1) row[i] = (row[i] + row[i - bpp]) & 0xff;
      return;
    case 2:
      for (let i = 0; i < stride; i += 1) row[i] = (row[i] + previous[i]) & 0xff;
      return;
    case 3:
      for (let i = 0; i < stride; i += 1) {
        const left = i >= bpp ? row[i - bpp] : 0;
        row[i] = (row[i] + ((left + previous[i]) >> 1)) & 0xff;
      }
      return;
    case 4:
      for (let i = 0; i < stride; i += 1) {
        const a = i >= bpp ? row[i - bpp] : 0;
        const b = previous[i];
        const c = i >= bpp ? previous[i - bpp] : 0;
        row[i] = (row[i] + paeth(a, b, c)) & 0xff;
      }
      return;
    default:
      throw new Error(`未知的 PNG 行过滤类型 ${filter}`);
  }
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function alphaAt(image: DecodedPng, x: number, y: number) {
  return image.pixels[(y * image.width + x) * 4 + 3];
}

function loadPng(relativePath: string): DecodedPng {
  const file = path.join(resDir, relativePath);
  assert.ok(existsSync(file), `缺少图标资源：${relativePath}`);
  return decodePng(file);
}

test('legacy 启动图标：各密度存在且尺寸正确', () => {
  for (const [density, size] of Object.entries(LEGACY_SIZES)) {
    for (const name of ['ic_launcher.png', 'ic_launcher_round.png']) {
      const image = loadPng(path.join(density, name));
      assert.equal(image.width, size, `${density}/${name} 宽应为 ${size}`);
      assert.equal(image.height, size, `${density}/${name} 高应为 ${size}`);
    }
  }
});

test('自适应前景：各密度存在且为 108dp 基准尺寸', () => {
  for (const [density, size] of Object.entries(FOREGROUND_SIZES)) {
    const image = loadPng(path.join(density, 'ic_launcher_foreground.png'));
    assert.equal(image.width, size, `${density} 前景宽应为 ${size}`);
    assert.equal(image.height, size, `${density} 前景高应为 ${size}`);
    assert.equal(image.colorType, 6, `${density} 前景必须是带 alpha 的 RGBA PNG`);
  }
});

test('自适应图标 XML 指向约定的前景与背景资源', () => {
  for (const name of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
    const file = path.join(resDir, 'mipmap-anydpi-v26', name);
    assert.ok(existsSync(file), `缺少 ${name}`);
    const xml = readFileSync(file, 'utf8');
    assert.match(xml, /<adaptive-icon[\s>]/, `${name} 必须是 adaptive-icon`);
    assert.match(xml, /android:drawable="@mipmap\/ic_launcher_foreground"/, `${name} 前景应引用 @mipmap/ic_launcher_foreground`);
    assert.match(xml, /android:drawable="@color\/ic_launcher_background"/, `${name} 背景应引用 @color/ic_launcher_background`);
  }
  const colors = readFileSync(path.join(resDir, 'values', 'ic_launcher_background.xml'), 'utf8');
  assert.match(colors, /<color name="ic_launcher_background">#[0-9A-Fa-f]{6}<\/color>/, '背景色必须是有效的十六进制颜色');
});

test('自适应前景：图案落在 66dp 安全圆内且像素足够', () => {
  for (const [density, size] of Object.entries(FOREGROUND_SIZES)) {
    const image = loadPng(path.join(density, 'ic_launcher_foreground.png'));
    const scale = size / 108; // 像素 → dp
    const center = size / 2;
    const safeRadius = 33 * scale; // 66dp 直径安全区
    let contentPixels = 0;
    let contentOutsideSafe = 0;
    let maxContentRadius = 0;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const alpha = alphaAt(image, x, y);
        if (alpha <= 40) continue; // 极淡的光晕/抗锯齿不算「主体图案」
        const distance = Math.hypot(x + 0.5 - center, y + 0.5 - center);
        contentPixels += 1;
        if (distance > safeRadius) contentOutsideSafe += 1;
        if (distance > maxContentRadius) maxContentRadius = distance;
      }
    }
    assert.ok(
      contentOutsideSafe === 0,
      `${density} 有 ${contentOutsideSafe} 个主体像素越出 66dp 安全圆（最大半径 ${(maxContentRadius / scale).toFixed(1)}dp）`,
    );
    // 安全区内必须真的有内容，避免退化成近乎全透明的空图标。
    const safeArea = Math.PI * safeRadius * safeRadius;
    const coverage = contentPixels / safeArea;
    assert.ok(coverage > 0.2, `${density} 安全圆内图案覆盖率 ${(coverage * 100).toFixed(1)}% 过低`);
    // 主体也不能缩得太小，否则桌面小尺寸下看不清；要求最外沿至少到 24dp。
    assert.ok(
      maxContentRadius / scale > 24,
      `${density} 图案最大半径只有 ${(maxContentRadius / scale).toFixed(1)}dp，桌面小尺寸可能看不清`,
    );
  }
});

test('legacy 圆形图标：四角透明、中心不透明', () => {
  for (const [density, size] of Object.entries(LEGACY_SIZES)) {
    const image = loadPng(path.join(density, 'ic_launcher_round.png'));
    const edge = Math.max(1, Math.round(size * 0.02));
    const corners: [number, number][] = [
      [0, 0],
      [size - 1, 0],
      [0, size - 1],
      [size - 1, size - 1],
    ];
    for (const [x, y] of corners) {
      assert.ok(alphaAt(image, x, y) < 8, `${density} 圆形图标角落 (${x},${y}) 应透明`);
    }
    // 沿边长 2% 的安全距离再采一圈，确认圆外确实被裁掉。
    for (let i = edge; i < size - edge; i += 1) {
      assert.ok(alphaAt(image, i, edge) < 8, `${density} 圆形图标上边缘第 ${i} 列应在圆外`);
      assert.ok(alphaAt(image, edge, i) < 8, `${density} 圆形图标左边缘第 ${i} 行应在圆外`);
    }
    const center = Math.floor(size / 2);
    assert.ok(alphaAt(image, center, center) > 200, `${density} 圆形图标中心必须不透明`);
  }
});

test('legacy 方形图标：不透明且四角有内容', () => {
  for (const [density, size] of Object.entries(LEGACY_SIZES)) {
    const image = loadPng(path.join(density, 'ic_launcher.png'));
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]]) {
      assert.equal(alphaAt(image, x, y), 255, `${density} 方形图标应为不透明底 (${x},${y})`);
    }
    const center = Math.floor(size / 2);
    assert.equal(alphaAt(image, center, center), 255, `${density} 方形图标中心应为不透明`);
  }
});

test('预览拼版已生成', () => {
  const file = path.join(root, 'docs', 'android-apk', 'icon-preview.png');
  assert.ok(existsSync(file), '缺少 docs/android-apk/icon-preview.png');
  const image = decodePng(file);
  assert.ok(image.width >= 800 && image.height >= 600, '预览拼版尺寸过小');
});
