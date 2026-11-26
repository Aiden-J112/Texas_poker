import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';

// 横屏与顶部裁切回归（Issue #45）。
//
// 公开接缝：真实建房按钮、真实 WebSocket 房间、浏览器几何。这里额外把
// `window.Capacitor` 伪装成安卓 APK 房主，因为「让朋友加入」的二维码和
// 复制链接只在 APK 房主上出现——K Pad 的裁切正是发生在这个面板上。
// 原生 LAN 宿主被指向本场景自己的本地联机服务，不改变被测的网页行为。
//
// 断言分三类：
// 1. 房间号 / 二维码 / 复制按钮 / 开始按钮都能滚到并落进视口（boundingBox）；
// 2. 关键按钮不小于 44×44；
// 3. 任何「内容比容器高」的容器都必须真的可滚动，不能被 overflow:hidden 静默裁掉。

const onlineUrl = process.env.ONLINE_URL;
const soloUrl = process.env.SOLO_URL;
const wsPort = Number(process.env.WS_URL ? new URL(process.env.WS_URL).port : NaN);
const output = process.env.RESPONSIVE_OUTPUT || 'output/playwright/responsive';
const navigationTimeout = Number(process.env.RESPONSIVE_NAV_TIMEOUT_MS) || 60_000;

if (!onlineUrl) throw new Error('ONLINE_URL is required (run through run-landscape.ts or run-responsive.ts)');
if (!wsPort) throw new Error('WS_URL is required so the fake LanHost can point at the real room server');
await fs.mkdir(output, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });
const results = [], errors = [];

/** K Pad / 安卓手机横屏：触屏 + 1.5 倍像素比，与真机 DPR 一致。 */
const landscapeViewports = [
  { width: 1280, height: 800, label: 'K Pad 横屏 1280x800' },
  { width: 1024, height: 768, label: 'K Pad 横屏 1024x768' },
  { width: 1024, height: 600, label: 'K Pad 横屏矮视口 1024x600' },
  { width: 800, height: 360, label: '安卓手机横屏 800x360' }
];

async function reachable(locator, label, { minSize = 44 } = {}) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.evaluate(element => {
    const r = element.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
      vw: innerWidth, vh: innerHeight,
      hit: hit === element || element.contains(hit)
    };
  });
  assert(
    box.x >= -1 && box.y >= -1 && box.right <= box.vw + 1 && box.bottom <= box.vh + 1,
    `${label} must be inside the viewport after scrolling: ${JSON.stringify(box)}`
  );
  assert(box.hit, `${label} must be the topmost hit target: ${JSON.stringify(box)}`);
  if (minSize) {
    assert(
      box.width >= minSize && box.height >= minSize,
      `${label} must stay a ${minSize}px touch target: ${JSON.stringify(box)}`
    );
  }
  return box;
}

/** 内容高于容器时必须真的是可滚动容器，否则就是被静默裁掉。 */
async function assertNoSilentClipping(page, viewportName) {
  const state = await page.evaluate(() => {
    const read = element => element && ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      overflowY: getComputedStyle(element).overflowY,
      overflowX: getComputedStyle(element).overflowX
    });
    return {
      doc: {
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight
      },
      body: read(document.body),
      lobby: read(document.querySelector('.poker-lobby')),
      stage: read(document.querySelector('.poker-stage'))
    };
  });
  assert(
    state.doc.scrollHeight <= state.doc.clientHeight + 1,
    `${viewportName}: the page itself must not scroll; overflow belongs to an inner container: ${JSON.stringify(state.doc)}`
  );
  for (const [name, container] of Object.entries({ lobby: state.lobby, stage: state.stage })) {
    if (!container) continue;
    const vertical = container.scrollHeight > container.clientHeight + 1;
    const horizontal = container.scrollWidth > container.clientWidth + 1;
    if (vertical || horizontal) {
      const overflowingAxis = vertical ? container.overflowY : container.overflowX;
      assert(
        /^(auto|scroll)$/.test(overflowingAxis),
        `${viewportName}: ${name} is ${vertical ? 'taller' : 'wider'} than it renders but overflow is '${overflowingAxis}', so content is silently clipped: ${JSON.stringify(container)}`
      );
    }
  }
  return state;
}

/** 面板顶部（房间号）与二维码必须能同时出现在一屏里。 */
async function assertShareAboveTheFold(page, viewportName, roomCode, qr) {
  await page.evaluate(() => {
    const lobby = document.querySelector('.poker-lobby');
    if (lobby) lobby.scrollTop = 0;
    document.querySelector('.poker-stage').scrollTop = 0;
  });
  const roomBox = await roomCode.boundingBox();
  const qrBox = await qr.boundingBox();
  const { vh } = await page.evaluate(() => ({ vh: innerHeight }));
  assert(roomBox && qrBox, `${viewportName}: room code and QR need measurable boxes`);
  assert(
    roomBox.y >= -1 && qrBox.y + qrBox.height <= vh + 1,
    `${viewportName}: room code and QR must share one screen; room=${JSON.stringify(roomBox)} qr=${JSON.stringify(qrBox)} vh=${vh}`
  );
}

/**
 * 以安卓 APK 房主的身份开房：伪造 Capacitor 插件，并把原生宿主指向本场景
 * 自己的联机服务，从而走进正式建房路径并渲染「让朋友加入」的二维码与链接。
 */
async function openApkHostShare(page, viewport) {
  const stubPort = wsPort;
  await page.addInitScript(`
    window.Capacitor = {
      isNativePlatform: function () { return true; },
      getPlatform: function () { return 'android'; },
      Plugins: { LanHost: {
        startHost: function () { return Promise.resolve({ port: ${stubPort}, urls: ['http://192.168.31.7:8080/'] }); },
        stopHost: function () { return Promise.resolve(); },
        send: function () { return Promise.resolve(); },
        closeClient: function () { return Promise.resolve(); },
        publishRoom: function () { return Promise.resolve(); },
        unpublishRoom: function () { return Promise.resolve(); },
        discoverRooms: function () { return Promise.resolve({ services: [] }); },
        addListener: function () { return Promise.resolve({ remove: function () { return Promise.resolve(); } }); }
      } }
    };
  `);
  await page.goto(onlineUrl);
  // APK 启动后先到模式入口（#43）：必须先选「创建牌桌」才会进联机大厅。
  // 这里走的是真实路径，不是绕过入口——K Pad 玩家也是这么点的。
  const createTableEntry = page.getByTestId('mode-entry-create-room');
  await createTableEntry.waitFor({ timeout: 30_000 });
  await createTableEntry.click();
  await page.getByRole('button', { name: '创建房间', exact: true }).waitFor();
  // 六座 + 五个电脑玩家是分享面板最高的形态，也是 K Pad 上最容易顶出视口的情形。
  await page.getByLabel('Seats', { exact: true }).selectOption('6');
  await page.getByLabel('Bots', { exact: true }).selectOption('5');
  await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
  await page.getByRole('button', { name: '创建房间', exact: true }).click();
  const copyRoomCode = page.getByRole('button', { name: '复制房间号' });
  try {
    await copyRoomCode.waitFor({ timeout: 20_000 });
  } catch (error) {
    console.log('LOBBY:', (await page.locator('.poker-lobby-panel').innerText()).slice(0, 900));
    throw error;
  }
  const qr = page.getByRole('img', { name: '用系统相机扫描即可打开牌桌网页' });
  await qr.waitFor({ timeout: 20_000 });
  const roomCode = page.getByText(/^房间 [A-Z0-9]{5}$/).first();
  await roomCode.waitFor();
  return { copyRoomCode, qr, roomCode };
}

async function newPage(viewport, { touch = true, deviceScaleFactor = 1.5 } = {}) {
  const context = await browser.newContext({ viewport, hasTouch: touch, deviceScaleFactor: touch ? deviceScaleFactor : 1 });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(navigationTimeout);
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    errors.push({ url: message.location().url, message: message.text() });
  });
  return { context, page };
}

try {
  for (const viewport of landscapeViewports) {
    const name = `landscape-share-${viewport.width}x${viewport.height}`;
    const { context, page } = await newPage(viewport);
    const failures = [];
    const check = async (label, run) => {
      try {
        await run();
      } catch (error) {
        failures.push(`${label}: ${error.message}`);
      }
    };
    try {
      const { copyRoomCode, qr, roomCode } = await openApkHostShare(page, viewport);
      await check('no silent clipping', () => assertNoSilentClipping(page, name));
      await check('room code + QR above the fold', () => assertShareAboveTheFold(page, name, roomCode, qr));
      // 打开分享页时玩家第一眼看到的画面：顶部对齐、房间号与二维码同屏。
      await page.screenshot({ path: `${output}/${name}-share-top.png` });
      await check('房间号', () => reachable(roomCode, `${name} 房间号`, { minSize: 0 }));
      await check('二维码', () => reachable(qr, `${name} 二维码`));
      await check('复制房间号', () => reachable(copyRoomCode, `${name} 复制房间号`));
      await check('复制链接', () => reachable(page.getByRole('button', { name: '复制链接' }), `${name} 复制链接`));
      const startGame = page.getByRole('button', { name: 'Start Game', exact: true });
      await check('Start Game', () => reachable(startGame, `${name} Start Game`));
      // 房间号与二维码同屏后，面板其余内容仍要能滚到。
      await check('当前玩家', () => reachable(page.getByText(/当前玩家：/), `${name} 当前玩家`, { minSize: 0 }));
      await page.screenshot({ path: `${output}/${name}-share.png` });

      // 同一台设备直接进入牌桌阶段：操作按钮仍要可达，且不该出现旋转提示（本身是横屏）。
      if (failures.length === 0) {
        await startGame.click();
        await page.getByRole('button', { name: 'Fold', exact: true }).waitFor({ timeout: 20_000 });
        await page.locator('.poker-lobby').waitFor({ state: 'detached' });
        await check('Fold', () => reachable(page.getByRole('button', { name: 'Fold', exact: true }), `${name} Fold`));
        await check('Call/Check', () => reachable(page.getByRole('button', { name: /^(Call|Check)/ }).first(), `${name} Call/Check`));
        await check('table no silent clipping', () => assertNoSilentClipping(page, `${name} 牌桌阶段`));
        await check('no rotate hint', async () => assert.equal(
          await page.getByText('建议横屏游玩', { exact: false }).isVisible(),
          false,
          `${name}: landscape must not ask the player to rotate`
        ));
        await page.screenshot({ path: `${output}/${name}-table.png` });
      }
      if (failures.length > 0) throw new Error(`\n  - ${failures.join('\n  - ')}`);
      results.push({ name, share: 'pass', table: 'pass', rotationHint: 'hidden' });
      console.log(`PASS ${name}: share / table / no clipping`);
    } catch (error) {
      // 场景在第一个 check 之前就失败时 failures 还是空的；把它记进去，
      // 否则末尾按 `failures.length` 过滤会把这条失败当成通过。
      const message = error.message;
      if (failures.length === 0) failures.push(message);
      failures.length ? console.log(`FAIL ${name}:\n  - ${failures.join('\n  - ')}`) : console.log(`FAIL ${name}: ${message}`);
      results.push({ name, failures });
      await page.screenshot({ path: `${output}/${name}-fail.png` }).catch(() => {});
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(
    results.filter(result => result.failures?.length),
    [],
    'every landscape viewport must show the share panel and table without clipping'
  );

  // 手机触屏双指缩放、旋转与恢复默认，过程不提交行动。
  {
    const viewport = { width: 375, height: 667 };
    const touch = await newPage(viewport);
    try {
      const page = touch.page;
      await page.goto(soloUrl);
      await page.getByLabel('Seats', { exact: true }).selectOption('2');
      await page.getByLabel('Bots', { exact: true }).selectOption('1');
      await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
      assert.equal(
        await page.getByText('建议横屏游玩', { exact: false }).isVisible(),
        false,
        'the rotation hint must stay hidden in the lobby: nothing has been laid out for landscape yet'
      );
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();
      await page.getByRole('button', { name: 'Fold', exact: true }).waitFor();
      assert.equal(await page.getByText('建议横屏游玩', { exact: false }).count(), 0);
      const fold = page.getByRole('button', { name: 'Fold', exact: true });
      const turn = page.getByRole('status', { name: '当前行动者' });
      const before = await turn.innerText();
      const viewport = page.locator('.poker-viewport');
      const card = page.locator('.poker-hand-cards .poker-card').first();
      const normalCard = await card.boundingBox();
      const session = await touch.context.newCDPSession(page);
      async function pinch(start, end) {
        const points = gap => [
          { x: 188 - gap, y: 100, id: 1 },
          { x: 188 + gap, y: 100, id: 2 }
        ];
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(start) });
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(end) });
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
      const surface = page.locator('.poker-game');
      const originalSurface = await surface.boundingBox();
      const assertSurfaceFits = async () => {
        const scaled = await surface.boundingBox();
        assert(Math.abs(scaled.width - originalSurface.width) < 2 && Math.abs(scaled.height - originalSurface.height) < 2,
          `the game uses the full screen while the contents scale: ${JSON.stringify(scaled)}`);
      };
      await pinch(60, 30);
      assert.equal(await viewport.getAttribute('data-zoom'), '0.8');
      await assertSurfaceFits();
      await reachable(fold, 'zoomed out Fold', { minSize: 43 });
      await reachable(page.getByRole('button', { name: '3BB', exact: true }), 'zoomed out preset', { minSize: 43 });
      assert((await card.boundingBox()).width < normalCard.width, 'hand and controls use the same zoom');
      await pinch(30, 61);
      assert.equal(await viewport.getAttribute('data-zoom'), '1.6');
      await assertSurfaceFits();
      await page.setViewportSize({ width: 667, height: 375 });
      assert.equal(await viewport.getAttribute('data-zoom'), '1.6');
      assert.equal(await turn.innerText(), before, 'pinches and rotation preserve the ongoing turn');
      const boardCards = page.locator('.poker-community-cards .poker-card-placeholder');
      const boardStage = page.locator('.poker-stage');
      await boardStage.evaluate(element => { element.scrollLeft = 0; });
      const stageBox = await boardStage.boundingBox();
      const leftCard = await boardCards.first().boundingBox();
      assert(leftCard.x >= stageBox.x - 1, 'the first card stays reachable at the left scroll edge');
      await boardCards.last().scrollIntoViewIfNeeded();
      const rightCard = await boardCards.last().boundingBox();
      assert(rightCard.x + rightCard.width <= stageBox.x + stageBox.width + 1, 'the last card also scrolls into view');
      await page.waitForTimeout(360);
      await page.getByRole('button', { name: '恢复默认缩放' }).click();
      assert.equal(await viewport.getAttribute('data-zoom'), '1');
      await reachable(fold, 'rotated Fold');
      await fold.click();
      await page.getByRole('region', { name: '本手结算' }).waitFor();
      results.push({ name: 'touch-pinch-rotate-and-reset' });
    } finally {
      await touch.context.close();
    }

    // 现有 375×667 响应式场景是桌面指针，不能被这条提示打扰。
    const desktop = await newPage(viewport, { touch: false });
    try {
      const page = desktop.page;
      await page.goto(soloUrl);
      await page.getByLabel('Seats', { exact: true }).selectOption('2');
      await page.getByLabel('Bots', { exact: true }).selectOption('1');
      await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();
      await page.getByRole('button', { name: 'Fold', exact: true }).waitFor();
      assert.equal(
        await page.getByText('建议横屏游玩', { exact: false }).isVisible(),
        false,
        'a desktop browser resized to portrait must not see the touch-only rotation hint'
      );
      results.push({ name: 'rotate-hint-375x667-desktop', hint: 'hidden' });
      console.log('PASS rotate-hint-375x667-desktop: desktop pointer keeps the current portrait layout');
    } finally {
      await desktop.context.close();
    }

    // 触屏但已经是横屏：不需要提示。
    const touchLandscape = await newPage({ width: 667, height: 375 });
    try {
      const page = touchLandscape.page;
      await page.goto(soloUrl);
      await page.getByLabel('Seats', { exact: true }).selectOption('2');
      await page.getByLabel('Bots', { exact: true }).selectOption('1');
      await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();
      await page.getByRole('button', { name: 'Fold', exact: true }).waitFor();
      assert.equal(
        await page.getByText('建议横屏游玩', { exact: false }).isVisible(),
        false,
        'touch landscape already has the full table view'
      );
      results.push({ name: 'rotate-hint-667x375-touch', hint: 'hidden' });
      console.log('PASS rotate-hint-667x375-touch: landscape needs no hint');
    } finally {
      await touchLandscape.context.close();
    }
  }

  assert.deepEqual(errors, [], 'landscape scenarios have no browser console/runtime errors');
  await fs.writeFile(`${output}/landscape-results.json`, JSON.stringify({ results, errors }, null, 2));
} finally {
  await browser.close();
}
