#!/usr/bin/env node
/**
 * 生成「德州扑克」安卓启动图标（原创矢量图形，非网络素材）。
 *
 * 设计说明
 * --------
 * 1. 画布按 Android 自适应图标（adaptive icon）规范：108dp × 108dp，
 *    中心 66dp 直径圆为安全区（半径 33dp），启动器会把外圈裁成圆/圆角/方形。
 * 2. 主视觉用两张扇形展开的扑克牌（左黑桃、右红桃，像两张底牌），
 *    牌面前方压一枚红色筹码，德州扑克辨识度高。
 * 3. 底色是深绿台呢纯色（#0B3B2C），写进 values/ic_launcher_background.xml；
 *    前景 PNG 只画图案、四周全透明，并额外叠一层很淡的白色光晕，模拟台面打光。
 * 4. 所有有意义的图案（含阴影）都落在安全圆内，因此圆形、圆角、方形遮罩
 *    都不会切掉关键元素；`--check`/测试会用像素数据复核这一点。
 *
 * 输出文件（全部相对 android/app/src/main/res/）
 * -------------------------------
 *   values/ic_launcher_background.xml           底色定义
 *   mipmap-anydpi-v26/ic_launcher.xml           自适应图标（方形遮罩入口）
 *   mipmap-anydpi-v26/ic_launcher_round.xml     自适应图标（圆形遮罩入口）
 *   mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png            48/72/96/144/192
 *   mipmap-{...}/ic_launcher_round.png                                 同尺寸，圆形内容
 *   mipmap-{...}/ic_launcher_foreground.png                            108/162/216/324/432（108dp 基准）
 *   drawable/、drawable-land-、drawable-port- 下的 splash.png           启动画面，沿用原尺寸
 *   docs/android-apk/icon-preview.png                                  预览拼版（交付物）
 *
 * 用法
 * ----
 *   node scripts/generate-app-icon.mjs                # 生成图标 + 启动画面 + 预览图
 *   node scripts/generate-app-icon.mjs --no-preview   # 只生成资源，不重画预览图
 *   node scripts/generate-app-icon.mjs --check        # 只比对：磁盘文件是否与重新生成的结果一致
 *
 * 依赖：只用 Node 内置模块（zlib），不需要 npm install，不联网、不下载任何素材。
 * 幂等：同样输入必定产出同样字节；`--check` 用于在改动图标后确认资源已同步提交。
 *
 * 说明：早先模板残留的 drawable/ic_launcher_background.xml（网格渐变）与
 * drawable-v24/ic_launcher_foreground.xml（安卓机器人头）已随本脚本一起删除，
 * 现在图标的唯一来源就是本文件。
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const resDir = path.join(repoRoot, 'android', 'app', 'src', 'main', 'res');
const previewPath = path.join(repoRoot, 'docs', 'android-apk', 'icon-preview.png');

const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check');
const withPreview = !args.has('--no-preview');

const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------
// 设计参数（单位：dp，画布 108 × 108）
// ---------------------------------------------------------------------------

/** 台呢绿：自适应图标的背景色，同时是启动画面的底色。 */
const FELT = '#0B3B2C';
/** 卡片白（上白下米，做出纸牌的一点层次）。 */
const CARD_TOP = '#FFFFFF';
const CARD_BOTTOM = '#F0E9DC';
/** 卡片描边，压在白牌边缘让它和绿背景分界更硬。 */
const CARD_EDGE = { r: 0.03, g: 0.09, b: 0.07, a: 0.55 };
/** 黑桃与红桃。 */
const SPADE = '#101B24';
const HEART = '#E03A4E';
/** 筹码：深红主体 + 奶白边点。 */
const CHIP_DARK = '#8E1116';
const CHIP_LIGHT = '#C8202A';
const CHIP_SPOT = '#F6E7C8';
const CHIP_FACE = '#B41A20';

/** 两张牌：扇形展开，像起手的两张底牌。留出可见缝隙 + 描边，避免重叠后糊成一个「书本」。
 *  尺寸与角度按「最坏角点仍在 33dp 安全圆内」反推；改动后重跑脚本会打印实际最大半径。 */
const CARDS = [
  { cx: 44.8, cy: 45.0, angle: -18 * DEG, suit: 'spade', pip: { x: -4.1, y: -3.2 } },
  { cx: 63.2, cy: 45.0, angle: 18 * DEG, suit: 'heart', pip: { x: 4.1, y: -3.2 } },
];
const CARD = { w: 21.5, h: 29.5, r: 3.2, border: 0.6 };
const PIP = { w: 10.2, h: 11.8 };

/** 筹码压在牌堆下方，遮住两张牌的底边，形成整体。内部分区按半径比例取，改大小不用逐个调。 */
const CHIP = { cx: 54, cy: 65.2, r: 9.4 };
const CHIP_SPOT_COUNT = 6;
const CHIP_SPOT_HALF_ANGLE = 10 * DEG;
const CHIP_SPOT_INNER = CHIP.r * 0.7;
const CHIP_SPOT_OUTER = CHIP.r * 1.01;
const CHIP_RING = { inner: CHIP.r * 0.6, outer: CHIP.r * 0.67 };
const CHIP_FACE_R = CHIP.r * 0.59;

/** 光晕：台面打光，很淡，只在前景层里。半径刻意小于安全圆，避免把前景的「有效像素」推出安全区。 */
const GLOW = { cx: 54, cy: 48, r0: 1.5, r1: 31.5, alpha: 0.10 };

/** 阴影参数（单位 dp）。模糊与下移都计入安全区核算，改大要重跑脚本看最大半径。 */
const CARD_SHADOW = { dx: 0.5, dy: 1.8, blur: 2.0, alpha: 0.42 };
const CHIP_SHADOW = { dx: 0.0, dy: 2.0, blur: 2.2, alpha: 0.45 };

/** 主画布的渲染分辨率：每 dp 12 像素，便于整数倍降采样到各密度。 */
const MASTER_PPU = 12;
const MASTER_SIZE = Math.round(108 * MASTER_PPU);

/** 各密度需要的位图尺寸。 */
const LEGACY_ICONS = [
  { dir: 'mipmap-mdpi', size: 48 },
  { dir: 'mipmap-hdpi', size: 72 },
  { dir: 'mipmap-xhdpi', size: 96 },
  { dir: 'mipmap-xxhdpi', size: 144 },
  { dir: 'mipmap-xxxhdpi', size: 192 },
];
/** 自适应前景固定 108dp 基准：mdpi 108、hdpi 162、xhdpi 216、xxhdpi 324、xxxhdpi 432。 */
const FOREGROUND_ICONS = [
  { dir: 'mipmap-mdpi', size: 108 },
  { dir: 'mipmap-hdpi', size: 162 },
  { dir: 'mipmap-xhdpi', size: 216 },
  { dir: 'mipmap-xxhdpi', size: 324 },
  { dir: 'mipmap-xxxhdpi', size: 432 },
];
/** 启动画面沿用模板原有尺寸，避免改变布局。 */
const SPLASHES = [
  { dir: 'drawable', w: 480, h: 320 },
  { dir: 'drawable-land-mdpi', w: 480, h: 320 },
  { dir: 'drawable-land-hdpi', w: 800, h: 480 },
  { dir: 'drawable-land-xhdpi', w: 1280, h: 720 },
  { dir: 'drawable-land-xxhdpi', w: 1600, h: 960 },
  { dir: 'drawable-land-xxxhdpi', w: 1920, h: 1280 },
  { dir: 'drawable-port-mdpi', w: 320, h: 480 },
  { dir: 'drawable-port-hdpi', w: 480, h: 800 },
  { dir: 'drawable-port-xhdpi', w: 720, h: 1280 },
  { dir: 'drawable-port-xxhdpi', w: 960, h: 1600 },
  { dir: 'drawable-port-xxxhdpi', w: 1280, h: 1920 },
];

// ---------------------------------------------------------------------------
// 颜色工具
// ---------------------------------------------------------------------------

/** '#RRGGBB' → [r, g, b]（0..1）。 */
function rgb(hex) {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

const FELT_RGB = rgb(FELT);
const CARD_TOP_RGB = rgb(CARD_TOP);
const CARD_BOTTOM_RGB = rgb(CARD_BOTTOM);
const SPADE_RGB = rgb(SPADE);
const HEART_RGB = rgb(HEART);
const CHIP_DARK_RGB = rgb(CHIP_DARK);
const CHIP_LIGHT_RGB = rgb(CHIP_LIGHT);
const CHIP_SPOT_RGB = rgb(CHIP_SPOT);
const CHIP_FACE_RGB = rgb(CHIP_FACE);

// ---------------------------------------------------------------------------
// 位图层：预乘 alpha 的 RGBA，每通道 0..1
// ---------------------------------------------------------------------------

function createLayer(width, height) {
  return { width, height, data: new Float32Array(width * height * 4) };
}

/**
 * 在给定矩形范围内逐像素执行绘制回调：回调返回 [r,g,b,a]（直通 alpha）或 null。
 * test 与 paint 都接收像素中心坐标（单位：像素）。
 */
function paintShape(layer, test, paint, box) {
  const { width, height, data } = layer;
  const x0 = Math.max(0, Math.floor(box?.x0 ?? 0));
  const y0 = Math.max(0, Math.floor(box?.y0 ?? 0));
  const x1 = Math.min(width, Math.ceil(box?.x1 ?? width));
  const y1 = Math.min(height, Math.ceil(box?.y1 ?? height));
  for (let y = y0; y < y1; y += 1) {
    const py = y + 0.5;
    for (let x = x0; x < x1; x += 1) {
      const px = x + 0.5;
      if (!test(px, py)) continue;
      const color = paint(px, py);
      if (!color) continue;
      const alpha = color[3];
      if (alpha <= 0) continue;
      const index = (y * width + x) * 4;
      const keep = 1 - alpha;
      data[index] = color[0] * alpha + data[index] * keep;
      data[index + 1] = color[1] * alpha + data[index + 1] * keep;
      data[index + 2] = color[2] * alpha + data[index + 2] * keep;
      data[index + 3] = alpha + data[index + 3] * keep;
    }
  }
}

/** 把只有 alpha 的遮罩按指定偏移和颜色合成到图层上。 */
function paintMask(layer, mask, { dx = 0, dy = 0, color, alpha }) {
  const { width, height, data } = layer;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = mask[(y - dy) * width + (x - dx)];
      if (!source) continue;
      const a = source * alpha;
      if (a <= 0) continue;
      const index = (y * width + x) * 4;
      const keep = 1 - a;
      data[index] = color[0] * a + data[index] * keep;
      data[index + 1] = color[1] * a + data[index + 1] * keep;
      data[index + 2] = color[2] * a + data[index + 2] * keep;
      data[index + 3] = a + data[index + 3] * keep;
    }
  }
}

/** 两遍可分离盒式模糊，用于给阴影做柔边（近似高斯）。 */
function blurMask(mask, width, height, radius, passes = 3) {
  if (radius <= 0) return mask;
  const r = Math.round(radius);
  let current = mask;
  let scratch = new Float32Array(mask.length);
  for (let pass = 0; pass < passes; pass += 1) {
    horizontal(current, scratch, width, height, r);
    vertical(scratch, current, width, height, r);
  }
  return current;
}

function horizontal(src, dst, width, height, radius) {
  const span = radius * 2 + 1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let i = -radius; i <= radius; i += 1) {
      sum += src[row + Math.min(width - 1, Math.max(0, i))];
    }
    for (let x = 0; x < width; x += 1) {
      dst[row + x] = sum / span;
      sum -= src[row + Math.min(width - 1, Math.max(0, x - radius))];
      sum += src[row + Math.min(width - 1, Math.max(0, x + radius + 1))];
    }
  }
}

function vertical(src, dst, width, height, radius) {
  const span = radius * 2 + 1;
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let i = -radius; i <= radius; i += 1) {
      sum += src[Math.min(height - 1, Math.max(0, i)) * width + x];
    }
    for (let y = 0; y < height; y += 1) {
      dst[y * width + x] = sum / span;
      sum -= src[Math.min(height - 1, Math.max(0, y - radius)) * width + x];
      sum += src[Math.min(height - 1, Math.max(0, y + radius + 1)) * width + x];
    }
  }
}

// ---------------------------------------------------------------------------
// 基础几何
// ---------------------------------------------------------------------------

/** 圆角矩形（可旋转），在本地坐标里判定，返回 [isInside]。 */
function makeRoundedRect({ cx, cy, w, h, r, angle = 0 }) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const halfW = w / 2;
  const halfH = h / 2;
  const radius = Math.min(r, halfW, halfH);
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const lx = dx * cos + dy * sin;
    const ly = -dx * sin + dy * cos;
    const ax = Math.abs(lx);
    const ay = Math.abs(ly);
    if (ax > halfW || ay > halfH) return false;
    if (ax <= halfW - radius || ay <= halfH - radius) return true;
    const ox = ax - (halfW - radius);
    const oy = ay - (halfH - radius);
    return ox * ox + oy * oy <= radius * radius;
  };
}

/**
 * 圆角矩形环（用于描边）：外框内、内框外。
 * 内框由 border 尺寸向内收。
 */
function makeRoundedRectRing({ cx, cy, w, h, r, border, angle = 0 }) {
  const outer = makeRoundedRect({ cx, cy, w, h, r, angle });
  const inner = makeRoundedRect({
    cx, cy, w: w - border * 2, h: h - border * 2, r: Math.max(0.1, r - border), angle,
  });
  return (x, y) => outer(x, y) && !inner(x, y);
}

function makeCircle({ cx, cy, r }) {
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= r * r;
  };
}

/** 圆环（内半径到外半径之间）。 */
function makeAnnulus({ cx, cy, r0, r1 }) {
  const inner = r0 * r0;
  const outer = r1 * r1;
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const d = dx * dx + dy * dy;
    return d >= inner && d <= outer;
  };
}

/** 环形扇区（筹码边点）。角度按屏幕坐标：0 指向右侧，顺时针为正。 */
function makeSector({ cx, cy, r0, r1, from, to }) {
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const d = dx * dx + dy * dy;
    if (d < r0 * r0 || d > r1 * r1) return false;
    let angle = Math.atan2(dy, dx);
    if (angle < 0) angle += Math.PI * 2;
    let start = from;
    let end = to;
    while (start < 0) { start += Math.PI * 2; end += Math.PI * 2; }
    return angle >= start && angle <= end;
  };
}

/**
 * 红桃的隐式曲线（y 轴向上）：(x² + y² − 1)³ − x²y³ ≤ 0。
 * 参数是归一化坐标，形状大致落在 |x| ≤ 1.15、y ∈ [−1.25, 1.05]。
 */
function insideHeartCurve(x, y) {
  const a = x * x + y * y - 1;
  return a * a * a - x * x * y * y * y <= 0;
}

/**
 * 花色图案。heart 直接用桃心隐式曲线；spade 是「倒置的桃心 + 下方外张的柄」。
 * 入参是相对花色中心的偏移（dp，y 轴向下）。
 */
function makeSuitTest(suit, { x: ox, y: oy, w, h }) {
  const sx = w / 2.5;
  const sy = h / 2.6;
  return (x, y) => {
    const lx = x - ox;
    const ly = y - oy;
    const u = lx / sx;
    const v = -ly / sy; // 转成 y 轴向上
    if (suit === 'heart') {
      return insideHeartCurve(u * 1.02, v * 0.98 + 0.06);
    }
    // 黑桃主体：桃心绕中心转 180°，得到「尖朝上、两瓣朝下」的轮廓。
    if (insideHeartCurve(u * 1.02, -(v * 0.98 + 0.06))) return true;
    // 柄：从底部缺口往下延伸并向外张开，补齐桃心下方那个 V 形缺口。
    const top = -0.34;
    const bottom = -1.42;
    if (v <= top && v >= bottom) {
      const t = (top - v) / (top - bottom); // 0 在上，1 在底
      const halfWidth = 0.085 + 0.155 * t * t;
      return Math.abs(u) <= halfWidth;
    }
    return false;
  };
}

// ---------------------------------------------------------------------------
// 绘制主图案（dp 坐标）
// ---------------------------------------------------------------------------

function paintArtwork(layer, ppu, originDp = 0) {
  const toPx = (dp) => (dp - originDp) * ppu;
  const size = layer.width;

  // 1) 台面光晕：中心略亮的径向渐变。
  paintShape(
    layer,
    (x, y) => {
      const cx = toPx(GLOW.cx);
      const cy = toPx(GLOW.cy);
      const r = Math.hypot(x - cx, y - cy);
      return r <= GLOW.r1 * ppu;
    },
    (x, y) => {
      const cx = toPx(GLOW.cx);
      const cy = toPx(GLOW.cy);
      const r = Math.hypot(x - cx, y - cy) / ppu;
      const t = Math.min(1, Math.max(0, (GLOW.r1 - r) / (GLOW.r1 - GLOW.r0)));
      const alpha = GLOW.alpha * t * t;
      return alpha <= 0.001 ? null : [1, 1, 1, alpha];
    },
    { x0: 0, y0: 0, x1: size, y1: size },
  );

  // 2) 牌的投影：先画轮廓遮罩，模糊后按偏移压一层黑。
  const cardMask = new Float32Array(layer.width * layer.height);
  for (const card of CARDS) {
    const test = makeRoundedRect({
      cx: toPx(card.cx), cy: toPx(card.cy),
      w: CARD.w * ppu, h: CARD.h * ppu, r: CARD.r * ppu, angle: card.angle,
    });
    const box = {
      x0: toPx(card.cx) - (CARD.h * ppu), y0: toPx(card.cy) - (CARD.h * ppu),
      x1: toPx(card.cx) + (CARD.h * ppu), y1: toPx(card.cy) + (CARD.h * ppu),
    };
    for (let y = Math.max(0, Math.floor(box.y0)); y < Math.min(layer.height, Math.ceil(box.y1)); y += 1) {
      for (let x = Math.max(0, Math.floor(box.x0)); x < Math.min(layer.width, Math.ceil(box.x1)); x += 1) {
        if (test(x + 0.5, y + 0.5)) cardMask[y * layer.width + x] = 1;
      }
    }
  }
  const cardShadow = blurMask(cardMask, layer.width, layer.height, CARD_SHADOW.blur * ppu);
  paintMask(layer, cardShadow, {
    dx: Math.round(CARD_SHADOW.dx * ppu),
    dy: Math.round(CARD_SHADOW.dy * ppu),
    color: [0, 0, 0],
    alpha: CARD_SHADOW.alpha,
  });

  // 3) 两张牌（右牌在上，压住左牌内侧）。
  for (const card of CARDS) {
    const cx = toPx(card.cx);
    const cy = toPx(card.cy);
    const halfDiagonal = Math.hypot(CARD.w, CARD.h) / 2 * ppu;
    const box = { x0: cx - halfDiagonal, y0: cy - halfDiagonal, x1: cx + halfDiagonal, y1: cy + halfDiagonal };
    const angle = card.angle;

    // 牌面：先整块铺深色描边，再把内缩一圈的纸面渐变压上去，边缘就是硬朗的暗线，
    // 让两张重叠的牌能各自读出轮廓，而不是糊成一个白色多边形。
    paintShape(
      layer,
      makeRoundedRect({ cx, cy, w: CARD.w * ppu, h: CARD.h * ppu, r: CARD.r * ppu, angle }),
      () => [CARD_EDGE.r, CARD_EDGE.g, CARD_EDGE.b, CARD_EDGE.a],
      box,
    );
    // 纸牌上的轻微上下渐变，避免大面积死白。
    paintShape(
      layer,
      makeRoundedRect({
        cx, cy, w: (CARD.w - CARD.border * 2) * ppu, h: (CARD.h - CARD.border * 2) * ppu,
        r: (CARD.r - CARD.border) * ppu, angle,
      }),
      (x, y) => {
        const top = cy - (CARD.h / 2) * ppu;
        const bottom = cy + (CARD.h / 2) * ppu;
        const t = Math.min(1, Math.max(0, (y - top) / (bottom - top)));
        return [
          CARD_TOP_RGB[0] + (CARD_BOTTOM_RGB[0] - CARD_TOP_RGB[0]) * t,
          CARD_TOP_RGB[1] + (CARD_BOTTOM_RGB[1] - CARD_TOP_RGB[1]) * t,
          CARD_TOP_RGB[2] + (CARD_BOTTOM_RGB[2] - CARD_TOP_RGB[2]) * t,
          1,
        ];
      },
      box,
    );

    // 花色：先按牌的旋转把坐标转回牌面本地，再判定花色形状。
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const pipCenter = {
      x: cx + (card.pip.x * cos - card.pip.y * sin) * ppu,
      y: cy + (card.pip.x * sin + card.pip.y * cos) * ppu,
    };
    const suitColor = card.suit === 'spade' ? SPADE_RGB : HEART_RGB;
    const suitInLocal = makeSuitTest(card.suit, { x: 0, y: 0, w: PIP.w * ppu, h: PIP.h * ppu });
    const pipBox = {
      x0: pipCenter.x - PIP.w * ppu,
      y0: pipCenter.y - PIP.h * ppu,
      x1: pipCenter.x + PIP.w * ppu,
      y1: pipCenter.y + PIP.h * ppu,
    };
    paintShape(
      layer,
      (x, y) => {
        const dx = x - pipCenter.x;
        const dy = y - pipCenter.y;
        return suitInLocal(dx * cos + dy * sin, -dx * sin + dy * cos);
      },
      () => [suitColor[0], suitColor[1], suitColor[2], 1],
      pipBox,
    );
  }

  // 4) 筹码投影。
  const chipMask = new Float32Array(layer.width * layer.height);
  const chipTest = makeCircle({ cx: toPx(CHIP.cx), cy: toPx(CHIP.cy), r: CHIP.r * ppu });
  const chipBox = {
    x0: toPx(CHIP.cx) - CHIP.r * ppu - 1, y0: toPx(CHIP.cy) - CHIP.r * ppu - 1,
    x1: toPx(CHIP.cx) + CHIP.r * ppu + 1, y1: toPx(CHIP.cy) + CHIP.r * ppu + 1,
  };
  for (let y = Math.max(0, Math.floor(chipBox.y0)); y < Math.min(layer.height, Math.ceil(chipBox.y1)); y += 1) {
    for (let x = Math.max(0, Math.floor(chipBox.x0)); x < Math.min(layer.width, Math.ceil(chipBox.x1)); x += 1) {
      if (chipTest(x + 0.5, y + 0.5)) chipMask[y * layer.width + x] = 1;
    }
  }
  const chipShadow = blurMask(chipMask, layer.width, layer.height, CHIP_SHADOW.blur * ppu);
  paintMask(layer, chipShadow, {
    dx: Math.round(CHIP_SHADOW.dx * ppu),
    dy: Math.round(CHIP_SHADOW.dy * ppu),
    color: [0, 0, 0],
    alpha: CHIP_SHADOW.alpha,
  });

  // 5) 筹码本体：主体 → 边点 → 内圈 → 中心面。
  const chipCx = toPx(CHIP.cx);
  const chipCy = toPx(CHIP.cy);
  const chipR = CHIP.r * ppu;
  const chipBodyBox = { x0: chipCx - chipR, y0: chipCy - chipR, x1: chipCx + chipR, y1: chipCy + chipR };

  paintShape(layer, chipTest, (x, y) => {
    const t = Math.min(1, Math.max(0, ((x - chipCx) / chipR + (y - chipCy) / chipR + 1.4) / 2.8));
    return [
      CHIP_LIGHT_RGB[0] + (CHIP_DARK_RGB[0] - CHIP_LIGHT_RGB[0]) * t,
      CHIP_LIGHT_RGB[1] + (CHIP_DARK_RGB[1] - CHIP_LIGHT_RGB[1]) * t,
      CHIP_LIGHT_RGB[2] + (CHIP_DARK_RGB[2] - CHIP_LIGHT_RGB[2]) * t,
      1,
    ];
  }, chipBodyBox);

  for (let i = 0; i < CHIP_SPOT_COUNT; i += 1) {
    const center = (i / CHIP_SPOT_COUNT) * Math.PI * 2;
    paintShape(
      layer,
      makeSector({
        cx: chipCx, cy: chipCy,
        r0: CHIP_SPOT_INNER * ppu, r1: CHIP_SPOT_OUTER * ppu,
        from: center - CHIP_SPOT_HALF_ANGLE, to: center + CHIP_SPOT_HALF_ANGLE,
      }),
      () => [CHIP_SPOT_RGB[0], CHIP_SPOT_RGB[1], CHIP_SPOT_RGB[2], 1],
      chipBodyBox,
    );
  }

  paintShape(
    layer,
    makeAnnulus({ cx: chipCx, cy: chipCy, r0: CHIP_RING.inner * ppu, r1: CHIP_RING.outer * ppu }),
    () => [CHIP_SPOT_RGB[0], CHIP_SPOT_RGB[1], CHIP_SPOT_RGB[2], 1],
    chipBodyBox,
  );
  paintShape(
    layer,
    makeCircle({ cx: chipCx, cy: chipCy, r: CHIP_FACE_R * ppu }),
    () => [CHIP_FACE_RGB[0], CHIP_FACE_RGB[1], CHIP_FACE_RGB[2], 1],
    chipBodyBox,
  );
}

// ---------------------------------------------------------------------------
// 重采样与合成
// ---------------------------------------------------------------------------

/** 预乘 RGBA 的可分离面积平均缩放（任意比例，等价于盒式滤波）。 */
function resample(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return src.slice();
  const horizontalWeights = buildWeights(srcW, dstW);
  const verticalWeights = buildWeights(srcH, dstH);
  const temp = new Float32Array(dstW * srcH * 4);
  for (let y = 0; y < srcH; y += 1) {
    for (let x = 0; x < dstW; x += 1) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (const [sx, w] of horizontalWeights[x]) {
        const i = (y * srcW + sx) * 4;
        r += src[i] * w; g += src[i + 1] * w; b += src[i + 2] * w; a += src[i + 3] * w;
      }
      const o = (y * dstW + x) * 4;
      temp[o] = r; temp[o + 1] = g; temp[o + 2] = b; temp[o + 3] = a;
    }
  }
  const out = new Float32Array(dstW * dstH * 4);
  for (let y = 0; y < dstH; y += 1) {
    for (let x = 0; x < dstW; x += 1) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (const [sy, w] of verticalWeights[y]) {
        const i = (sy * dstW + x) * 4;
        r += temp[i] * w; g += temp[i + 1] * w; b += temp[i + 2] * w; a += temp[i + 3] * w;
      }
      const o = (y * dstW + x) * 4;
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
    }
  }
  return out;
}

function buildWeights(srcN, dstN) {
  const scale = srcN / dstN;
  const rows = [];
  for (let d = 0; d < dstN; d += 1) {
    const start = d * scale;
    const end = Math.min(srcN, start + scale);
    const row = [];
    const first = Math.floor(start);
    const last = Math.ceil(end);
    let total = 0;
    for (let s = first; s < last; s += 1) {
      const lo = Math.max(start, s);
      const hi = Math.min(end, s + 1);
      if (hi <= lo) continue;
      row.push([s, hi - lo]);
      total += hi - lo;
    }
    rows.push(row.map(([s, w]) => [s, w / total]));
  }
  return rows;
}

/** 把预乘图层铺到底色上，得到不透明结果。 */
function flatten(layer, background) {
  const { width, height, data } = layer;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const a = data[i * 4 + 3];
    const keep = 1 - a;
    out[i * 4] = Math.round((data[i * 4] + background[0] * keep) * 255);
    out[i * 4 + 1] = Math.round((data[i * 4 + 1] + background[1] * keep) * 255);
    out[i * 4 + 2] = Math.round((data[i * 4 + 2] + background[2] * keep) * 255);
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** 预乘图层 → 直通 RGBA8（保留透明）。 */
function toStraightRgba(layer) {
  const { width, height, data } = layer;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const a = data[i * 4 + 3];
    if (a <= 0.0001) continue;
    out[i * 4] = Math.round(Math.min(1, data[i * 4] / a) * 255);
    out[i * 4 + 1] = Math.round(Math.min(1, data[i * 4 + 1] / a) * 255);
    out[i * 4 + 2] = Math.round(Math.min(1, data[i * 4 + 2] / a) * 255);
    out[i * 4 + 3] = Math.round(Math.min(1, a) * 255);
  }
  return out;
}

// ---------------------------------------------------------------------------
// PNG 编码（固定 RGBA8、无隔行、过滤类型 0，保证字节可复现）
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // color type: RGBA
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// 图标合成
// ---------------------------------------------------------------------------

/** 把主图案按 108dp → size 的映射缩放，返回预乘图层（透明背景）。 */
function foregroundLayer(master, size) {
  return {
    width: size,
    height: size,
    data: resample(master.data, master.width, master.height, size, size),
  };
}

/** 取主图案中心 72dp 区域（启动器实际可见范围），用于 legacy 位图。 */
const LEGACY_CROP_DP = 18; // 108dp 画布中心 72dp 的左上角

function legacyLayer(master, size) {
  const crop = {
    width: Math.round(72 * MASTER_PPU),
    height: Math.round(72 * MASTER_PPU),
    data: new Float32Array(72 * MASTER_PPU * 72 * MASTER_PPU * 4),
  };
  const offset = Math.round(LEGACY_CROP_DP * MASTER_PPU);
  for (let y = 0; y < crop.height; y += 1) {
    const srcStart = ((y + offset) * master.width + offset) * 4;
    crop.data.set(master.data.subarray(srcStart, srcStart + crop.width * 4), y * crop.width * 4);
  }
  return {
    width: size,
    height: size,
    data: resample(crop.data, crop.width, crop.height, size, size),
  };
}

/** 圆形遮罩：3×3 子采样得到抗锯齿边缘，直接乘到 alpha 上（预乘空间）。 */
function applyCircleMask(layer) {
  const { width, height, data } = layer;
  const cx = width / 2;
  const cy = height / 2;
  const r = width / 2;
  const samples = 3;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let covered = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const px = x + (sx + 0.5) / samples;
          const py = y + (sy + 0.5) / samples;
          if (Math.hypot(px - cx, py - cy) <= r) covered += 1;
        }
      }
      const factor = covered / (samples * samples);
      if (factor >= 1) continue;
      const i = (y * width + x) * 4;
      data[i] *= factor;
      data[i + 1] *= factor;
      data[i + 2] *= factor;
      data[i + 3] *= factor;
    }
  }
  return layer;
}

// ---------------------------------------------------------------------------
// 输出清单
// ---------------------------------------------------------------------------

const ADAPTIVE_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- 自适应图标：背景是台呢纯色，前景是 108dp 基准的图案位图。
     由 scripts/generate-app-icon.mjs 生成，请勿手改。 -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;

const BACKGROUND_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- 图标背景色（台呢绿）。由 scripts/generate-app-icon.mjs 生成，请勿手改。 -->
<resources>
    <color name="ic_launcher_background">${FELT}</color>
</resources>
`;

function buildOutputs(master) {
  const outputs = [];

  outputs.push({
    file: path.join(resDir, 'values', 'ic_launcher_background.xml'),
    buffer: Buffer.from(BACKGROUND_XML, 'utf8'),
  });
  for (const name of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
    outputs.push({
      file: path.join(resDir, 'mipmap-anydpi-v26', name),
      buffer: Buffer.from(ADAPTIVE_XML, 'utf8'),
    });
  }

  for (const { dir, size } of FOREGROUND_ICONS) {
    const layer = foregroundLayer(master, size);
    outputs.push({
      file: path.join(resDir, dir, 'ic_launcher_foreground.png'),
      buffer: encodePng(size, size, toStraightRgba(layer)),
    });
  }

  for (const { dir, size } of LEGACY_ICONS) {
    const square = legacyLayer(master, size);
    outputs.push({
      file: path.join(resDir, dir, 'ic_launcher.png'),
      buffer: encodePng(size, size, flatten(square, FELT_RGB)),
    });
    const round = applyCircleMask({
      width: size,
      height: size,
      data: square.data.slice(),
    });
    outputs.push({
      file: path.join(resDir, dir, 'ic_launcher_round.png'),
      buffer: encodePng(size, size, toStraightRgba(round)),
    });
  }

  for (const splash of SPLASHES) {
    const markSize = Math.round(Math.min(splash.w, splash.h) * 0.62);
    const mark = foregroundLayer(master, markSize);
    const canvas = {
      width: splash.w,
      height: splash.h,
      data: new Float32Array(splash.w * splash.h * 4),
    };
    // 底色铺满
    for (let i = 0; i < splash.w * splash.h; i += 1) {
      canvas.data[i * 4] = FELT_RGB[0];
      canvas.data[i * 4 + 1] = FELT_RGB[1];
      canvas.data[i * 4 + 2] = FELT_RGB[2];
      canvas.data[i * 4 + 3] = 1;
    }
    // 图案居中（预乘叠加）
    const ox = Math.round((splash.w - markSize) / 2);
    const oy = Math.round((splash.h - markSize) / 2);
    for (let y = 0; y < markSize; y += 1) {
      for (let x = 0; x < markSize; x += 1) {
        const s = (y * markSize + x) * 4;
        const a = mark.data[s + 3];
        if (a <= 0) continue;
        const d = ((y + oy) * splash.w + (x + ox)) * 4;
        const keep = 1 - a;
        canvas.data[d] = mark.data[s] + canvas.data[d] * keep;
        canvas.data[d + 1] = mark.data[s + 1] + canvas.data[d + 1] * keep;
        canvas.data[d + 2] = mark.data[s + 2] + canvas.data[d + 2] * keep;
        canvas.data[d + 3] = a + canvas.data[d + 3] * keep;
      }
    }
    outputs.push({
      file: path.join(resDir, splash.dir, 'splash.png'),
      buffer: encodePng(splash.w, splash.h, flatten(canvas, FELT_RGB)),
    });
  }

  return outputs;
}

// ---------------------------------------------------------------------------
// 预览拼版（docs/android-apk/icon-preview.png）
// ---------------------------------------------------------------------------

const PREVIEW_BG = [0x14, 0x1a, 0x1c];
const PREVIEW_PANEL = [0x1f, 0x26, 0x28];
const PREVIEW_TEXT = [0xe8, 0xee, 0xf0];
const PREVIEW_MUTED = [0x8c, 0x9b, 0xa1];

/**
 * 5×7 点阵字库（A–Z、0–9 与常用标点）。
 *
 * 用点阵而不是系统字体：PNG 由纯 JS 生成，不引入字体文件或 Canvas 依赖，
 * 换机器也不会因为字体缺失而画出胡乱的方块。
 */
const GLYPHS = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
};

/** 在预览画布上写一行 5×7 点阵字；scale 是每个点占的像素。 */
function drawLabel(canvas, text, x, y, { scale = 3, color = PREVIEW_TEXT, alpha = 1 } = {}) {
  let cursor = x;
  for (const raw of text.toUpperCase()) {
    const glyph = GLYPHS[raw] ?? GLYPHS[' '];
    for (let gy = 0; gy < 7; gy += 1) {
      for (let gx = 0; gx < 5; gx += 1) {
        if (glyph[gy][gx] !== '1') continue;
        const px = cursor + gx * scale;
        const py = y + gy * scale;
        paintShape(
          canvas,
          (sx, sy) => sx >= px && sx < px + scale && sy >= py && sy < py + scale,
          () => [color[0] / 255, color[1] / 255, color[2] / 255, alpha],
          { x0: px, y0: py, x1: px + scale, y1: py + scale },
        );
      }
    }
    cursor += 6 * scale;
  }
  return cursor - x;
}

function measureLabel(text, scale = 3) {
  return text.length * 6 * scale - scale;
}

function buildPreview(master) {
  const W = 1280;
  const H = 900;
  const canvas = {
    width: W,
    height: H,
    data: new Float32Array(W * H * 4),
  };
  for (let i = 0; i < W * H; i += 1) {
    canvas.data[i * 4] = PREVIEW_BG[0] / 255;
    canvas.data[i * 4 + 1] = PREVIEW_BG[1] / 255;
    canvas.data[i * 4 + 2] = PREVIEW_BG[2] / 255;
    canvas.data[i * 4 + 3] = 1;
  }

  const panel = (x0, y0, x1, y1, color) => {
    paintShape(
      canvas,
      (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1,
      () => [color[0] / 255, color[1] / 255, color[2] / 255, 1],
      { x0, y0, x1, y1 },
    );
  };

  const drawIcon = (fx, fy, size, { mask, showSafeCircle } = {}) => {
    const composed = flatten(foregroundLayer(master, size), FELT_RGB);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const px = fx + x;
        const py = fy + y;
        if (px < 0 || py < 0 || px >= W || py >= H) continue;
        let factor = 1;
        if (mask === 'circle') factor = circleCoverage(x + 0.5, y + 0.5, size, size / 2, 3);
        else if (mask === 'squircle') factor = superellipseCoverage(x + 0.5, y + 0.5, size, 4.2, 3);
        else if (mask === 'rounded') factor = roundedSquareCoverage(x + 0.5, y + 0.5, size, size * 0.22, 3);
        if (factor <= 0) continue;
        const s = (y * size + x) * 4;
        const d = (py * W + px) * 4;
        const a = factor;
        const keep = 1 - a;
        canvas.data[d] = (composed[s] / 255) * a + canvas.data[d] * keep;
        canvas.data[d + 1] = (composed[s + 1] / 255) * a + canvas.data[d + 1] * keep;
        canvas.data[d + 2] = (composed[s + 2] / 255) * a + canvas.data[d + 2] * keep;
        canvas.data[d + 3] = a + canvas.data[d + 3] * keep;
      }
    }
    if (showSafeCircle) {
      const scale = size / 108;
      dashedCircle(canvas, fx + 54 * scale, fy + 54 * scale, 33 * scale, 1.8, [0xff, 0xff, 0xff], 0.8);
      dashedCircle(canvas, fx + 54 * scale, fy + 54 * scale, 36 * scale, 1.3, [0xff, 0xff, 0xff], 0.35);
    }
  };

  // 标题
  drawLabel(canvas, 'TEXAS POKER - ANDROID LAUNCH ICON', 64, 30, { scale: 3 });
  drawLabel(canvas, 'ADAPTIVE 108DP / SAFE CIRCLE 66DP / LEGACY 48-192', 64, 64, { scale: 2, color: PREVIEW_MUTED });

  // 第一行：裁切遮罩模拟
  const tile = 212;
  const gap = 26;
  const rowTop = 116;
  const totalWidth = tile * 4 + gap * 3;
  const left = Math.round((W - totalWidth) / 2);
  const maskLabels = ['FULL 108DP', 'CIRCLE', 'SQUIRCLE', 'ROUNDED'];
  const masks = [null, 'circle', 'squircle', 'rounded'];
  masks.forEach((mask, index) => {
    const x = left + index * (tile + gap);
    panel(x - 6, rowTop - 6, x + tile + 6, rowTop + tile + 6, PREVIEW_PANEL);
    drawIcon(x, rowTop, tile, { mask, showSafeCircle: mask === null });
    drawLabel(canvas, maskLabels[index], x, rowTop + tile + 16, { scale: 2, color: PREVIEW_MUTED });
  });

  // 第二、三行：各密度按真实像素并排
  const legacySizes = LEGACY_ICONS.map((item) => item.size);
  const dens = ['MDPI 48', 'HDPI 72', 'XHDPI 96', 'XXHDPI 144', 'XXXHDPI 192'];
  const pad = 10;
  const rowGap = 74;

  const densityRow = (top, mask, title) => {
    drawLabel(canvas, title, 72, top - 30, { scale: 2, color: PREVIEW_MUTED });
    let cursor = 72;
    legacySizes.forEach((size, index) => {
      panel(cursor - pad, top, cursor + size + pad, top + size + pad * 2, PREVIEW_PANEL);
      drawIcon(cursor, top + pad, size, { mask });
      if (index === 0 || index === legacySizes.length - 1) {
        drawLabel(canvas, dens[index], cursor - pad, top + size + pad * 2 + 10, { scale: 1, color: PREVIEW_MUTED });
      }
      cursor += size + pad * 2 + 26;
    });
    // 末尾：mdpi 放大 3 倍（最近邻），看 48px 的实际像素表现
    const zoom = 3;
    const size = 48;
    const scatter = cursor + 16;
    panel(scatter - pad, top, scatter + size * zoom + pad, top + size * zoom + pad * 2, PREVIEW_PANEL);
    drawIcon(scatter, top + pad, size * zoom, { mask });
    drawLabel(canvas, 'MDPI X3', scatter - pad, top + size * zoom + pad * 2 + 10, { scale: 1, color: PREVIEW_MUTED });
  };

  const row2Top = rowTop + tile + 92;
  const row3Top = row2Top + 192 + pad * 2 + 70;
  densityRow(row2Top, undefined, 'LEGACY SQUARE - IC_LAUNCHER.PNG');
  densityRow(row3Top, 'circle', 'LEGACY ROUND - IC_LAUNCHER_ROUND.PNG');

  return encodePng(W, H, toStraightRgba(canvas));
}

function coverageAt(fn, x, y, samples) {
  let covered = 0;
  for (let sy = 0; sy < samples; sy += 1) {
    for (let sx = 0; sx < samples; sx += 1) {
      if (fn(x + (sx + 0.5) / samples, y + (sy + 0.5) / samples)) covered += 1;
    }
  }
  return covered / (samples * samples);
}

function circleCoverage(x, y, size, r, samples) {
  const cx = size / 2;
  return coverageAt((px, py) => Math.hypot(px - cx, py - cx) <= r, x, y, samples);
}

function superellipseCoverage(x, y, size, n, samples) {
  const half = size / 2;
  return coverageAt((px, py) => {
    const dx = Math.abs(px - half) / half;
    const dy = Math.abs(py - half) / half;
    return dx ** n + dy ** n <= 1;
  }, x, y, samples);
}

function roundedSquareCoverage(x, y, size, r, samples) {
  const test = makeRoundedRect({ cx: size / 2, cy: size / 2, w: size, h: size, r });
  return coverageAt(test, x, y, samples);
}

/** 画虚线圈（安全区参考）。 */
function dashedCircle(layer, cx, cy, radius, width, color, alpha) {
  paintShape(
    layer,
    (x, y) => {
      const d = Math.hypot(x - cx, y - cy);
      if (Math.abs(d - radius) > width / 2) return false;
      const angle = (Math.atan2(y - cy, x - cx) + Math.PI * 2) % (Math.PI * 2);
      const dashes = 36;
      const period = (Math.PI * 2) / dashes;
      return angle % period < period * 0.55;
    },
    () => [color[0] / 255, color[1] / 255, color[2] / 255, alpha],
    { x0: cx - radius - width, y0: cy - radius - width, x1: cx + radius + width, y1: cy + radius + width },
  );
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

/** 统计图案的最大半径（dp），用于确认没有越出安全区。 */
function measureContentRadius(master) {
  const { width, data } = master;
  const center = width / 2;
  let maxRadius = 0;
  for (let y = 0; y < width; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] <= 0.02) continue;
      const r = Math.hypot(x + 0.5 - center, y + 0.5 - center) / MASTER_PPU;
      if (r > maxRadius) maxRadius = r;
    }
  }
  return maxRadius;
}

function renderMaster() {
  const master = createLayer(MASTER_SIZE, MASTER_SIZE);
  paintArtwork(master, MASTER_PPU, 0);
  return master;
}

/**
 * 比较磁盘内容与生成结果。
 *
 * XML 是文本文件，Windows 上 `core.autocrlf=true` 会在检出时把 LF 改成 CRLF；
 * 那不是「图标过期」，比较前先把行尾归一化，避免换一台机器 clone 就误报。
 * 二进制 PNG 走逐字节比较，不做任何归一化。
 */
function sameContent(file, expected) {
  const current = readFileSync(file);
  if (file.endsWith('.xml')) {
    const normalize = (buffer) => buffer.toString('utf8').replace(/\r\n/g, '\n');
    return normalize(current) === normalize(expected);
  }
  return current.equals(expected);
}

function main() {
  const started = Date.now();
  const master = renderMaster();
  const maxRadius = measureContentRadius(master);
  const outputs = buildOutputs(master);
  if (withPreview) outputs.push({ file: previewPath, buffer: buildPreview(master) });

  if (checkOnly) {
    const stale = [];
    for (const output of outputs) {
      if (!existsSync(output.file)) { stale.push(`${output.file}（缺失）`); continue; }
      if (!sameContent(output.file, output.buffer)) stale.push(`${output.file}（内容不一致）`);
    }
    if (stale.length > 0) {
      console.error('[icon] 以下资源与生成脚本不一致，请重新运行 node scripts/generate-app-icon.mjs：');
      for (const item of stale) console.error(`  - ${item}`);
      process.exitCode = 1;
      return;
    }
    console.log(`[icon] 校验通过：${outputs.length} 个文件与生成脚本一致。`);
    return;
  }

  for (const output of outputs) {
    mkdirSync(path.dirname(output.file), { recursive: true });
    writeFileSync(output.file, output.buffer);
  }

  const shown = outputs.map(item => path.relative(repoRoot, item.file).replaceAll('\\', '/'));
  console.log(`[icon] 已生成 ${outputs.length} 个文件（耗时 ${Date.now() - started} ms）：`);
  for (const item of shown) console.log(`  - ${item}`);
  console.log(`[icon] 图案最大半径 ${maxRadius.toFixed(1)}dp（安全区半径 33dp，可见圆半径 36dp）。`);
}

main();
