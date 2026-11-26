import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';

/**
 * #43 浏览器层证据：APK 模式入口 + 浏览器行为不变。
 *
 * APK 场景用 `addInitScript` 注入 Capacitor 全局，模拟「安卓 WebView + LanHost 插件」，
 * 且插件的 `startHost` 固定以 LAN_PERMISSION_DENIED 拒绝——这就是「拒绝局域网权限」。
 * 页面本身仍是 `vite --mode online`（APK 的构建模式），所以旧实现会直接进联机大厅；
 * 新实现必须显示入口，并且单人能开局打完一手。
 */
const soloUrl = process.env.SOLO_URL;
const onlineUrl = process.env.ONLINE_URL;
const output = process.env.MODE_ENTRY_OUTPUT || 'output/playwright/mode-entry';
const navigationTimeout = Number(process.env.MODE_ENTRY_NAV_TIMEOUT_MS) || 60_000;
assert(soloUrl && onlineUrl, '需要 SOLO_URL 与 ONLINE_URL（由 run-mode-entry.ts 注入）');
await fs.mkdir(output, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });
const results = [];
const errors = [];

async function newPage(viewport = { width: 667, height: 375 }) {
  const page = await browser.newPage({ viewport });
  page.setDefaultNavigationTimeout(navigationTimeout);
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') errors.push({ url: message.location().url, message: message.text() });
  });
  await page.addInitScript(() => {
    let seed = 20261124;
    Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  });
  return page;
}

/** 模拟安卓 APK：原生平台 + LanHost 插件，但所有局域网调用都以权限拒绝失败。 */
async function installApkRuntime(page, services = null) {
  await page.addInitScript(services => {
    const calls = [];
    window.__lanHostCalls = calls;
    const deny = method => async () => {
      calls.push(method);
      const error = new Error('用户拒绝了局域网权限');
      error.code = 'LAN_PERMISSION_DENIED';
      throw error;
    };
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        LanHost: {
          startHost: deny('startHost'),
          stopHost: async () => {},
          send: async () => {},
          closeClient: async () => {},
          publishRoom: deny('publishRoom'),
          unpublishRoom: async () => {},
          discoverRooms: async () => {
            calls.push('discoverRooms');
            if (services) return { services };
            const error = new Error('用户拒绝了局域网权限');
            error.code = 'LAN_PERMISSION_DENIED';
            throw error;
          },
          addListener: async () => ({ remove: async () => {} })
        }
      }
    };
  }, services);
}

const settlement = page => page.getByRole('region', { name: '本手结算' });

function watchChips() {
  window.__chipFlights = [];
  new MutationObserver(records => {
    for (const record of records) for (const chip of record.addedNodes) {
      if (chip instanceof HTMLElement && chip.matches('.poker-chip-flight')) {
        window.__chipFlights.push(Number(chip.dataset.chipPlayer));
      }
    }
  }).observe(document, { childList: true, subtree: true });
}

/** 入口按钮必须能滚动到屏幕内、点到中心、且不小于 44px（手机与横屏都适用）。 */
async function reachable(locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.evaluate(element => {
    const r = element.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { x: r.x, y: r.y, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight,
      hit: hit === element || element.contains(hit) };
  });
  assert(box.x >= -1 && box.y >= -1 && box.x + box.width <= box.vw + 1 && box.y + box.height <= box.vh + 1,
    `入口按钮超出视口：${await locator.innerText()} ${JSON.stringify(box)}`);
  assert(box.hit, `入口按钮中心点不可点：${await locator.innerText()} ${JSON.stringify(box)}`);
  assert(box.width >= 44 && box.height >= 44, `入口按钮小于 44px：${await locator.innerText()} ${JSON.stringify(box)}`);
}

try {
  // 1) APK + 拒绝局域网权限：入口必须出现，单人能配置并打完一手。
  for (const viewport of [{ width: 667, height: 375 }, { width: 375, height: 667 }]) {
    const name = `apk-${viewport.width}x${viewport.height}`;
    const page = await newPage(viewport);
    try {
      await installApkRuntime(page);
      await page.goto(onlineUrl);
      const entry = page.getByTestId('mode-entry');
      await entry.waitFor();
      const options = await entry.getByRole('button').allTextContents();
      assert(options.some(text => text.includes('单人对战')), `入口要提供单人对战：${JSON.stringify(options)}`);
      assert(options.some(text => text.includes('创建牌桌')), `入口要提供创建牌桌：${JSON.stringify(options)}`);
      assert(options.some(text => text.includes('加入牌桌')), `入口要提供加入牌桌：${JSON.stringify(options)}`);
      // 三个入口在手机竖屏和 K Pad 横屏都要能滚到、点到。
      for (const testId of ['mode-entry-solo', 'mode-entry-create-room', 'mode-entry-join-room']) {
        await reachable(page.getByTestId(testId));
      }
      assert.equal(await page.getByText('状态：在线', { exact: true }).count(), 0, 'APK 启动不应直接进联机大厅');
      await page.screenshot({ path: `${output}/${name}-mode-entry.png` });

      await page.getByTestId('mode-entry-solo').click();
      await page.getByLabel('Seats', { exact: true }).selectOption('2');
      await page.getByLabel('Bots', { exact: true }).selectOption('1');
      await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();
      await page.getByRole('button', { name: 'Fold', exact: true }).waitFor();
      await page.screenshot({ path: `${output}/${name}-solo-hand.png` });
      await page.getByRole('button', { name: 'Fold', exact: true }).click();
      await settlement(page).waitFor({ timeout: 20_000 });
      const nextHand = settlement(page).getByRole('button', { name: '下一手', exact: true });
      await nextHand.waitFor();
      // 结算在 APK 外壳里也要能滚到、点到，不能因为多了一条「返回入口」栏就被裁掉。
      await reachable(settlement(page));
      await reachable(nextHand);
      const calls = await page.evaluate(() => window.__lanHostCalls || []);
      assert.deepEqual(calls, [], `单机路径不得调用任何 LanHost 方法，实际：${JSON.stringify(calls)}`);
      await page.screenshot({ path: `${output}/${name}-solo-settlement.png` });

      // 回入口：单机界面卸载，入口重新出现，且再次进入时是全新牌桌。
      await page.getByRole('button', { name: '返回入口', exact: true }).click();
      await page.getByTestId('mode-entry').waitFor();
      assert.equal(await settlement(page).count(), 0, '返回入口会卸载单机结算');
      results.push({ name: `${name}-permission-denied-solo`, options: options.length, settle: true, lanHostCalls: 0 });
      console.log(`PASS ${name}-permission-denied-solo: 入口出现、单人打完一手、LanHost 零调用`);
    } finally {
      await page.close();
    }
  }

  // 2) APK 单人 → 入口 → 创建牌桌：进联机大厅时没有单机残留，权限被拒时有可执行提示。
  {
    const page = await newPage();
    try {
      await installApkRuntime(page);
      await page.goto(onlineUrl);
      await page.getByTestId('mode-entry-solo').click();
      await page.getByLabel('Seats', { exact: true }).selectOption('6');
      await page.getByLabel('Bots', { exact: true }).selectOption('5');
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();
      await page.getByRole('button', { name: 'Fold', exact: true }).waitFor();
      await page.getByRole('button', { name: '返回入口', exact: true }).click();
      await page.getByTestId('mode-entry-create-room').click();
      assert.equal(await page.getByPlaceholder('例如 ABC12').count(), 0, '建房入口直接显示建房表单');
      assert.equal(await page.getByRole('button', { name: '加入房间', exact: true }).count(), 0);
      // 建房不继承单机的 6 座 5 电脑设置。
      await page.getByRole('button', { name: '创建房间', exact: true }).waitFor();
      assert.equal(await page.getByLabel('Seats', { exact: true }).inputValue(), '3', '联机大厅用默认 3 座');
      assert.equal(await page.getByLabel('Bots', { exact: true }).inputValue(), '1', '联机大厅用默认 1 电脑');
      assert.equal(await page.getByRole('region', { name: '本手结算' }).count(), 0);
      await page.getByRole('button', { name: '创建房间', exact: true }).click();
      await page.getByText(/系统拒绝了局域网权限/).waitFor({ timeout: 10_000 });
      await page.getByRole('button', { name: '返回入口', exact: true }).click();
      await page.getByTestId('mode-entry-join-room').click();
      const codeInput = page.getByPlaceholder('例如 ABC12');
      await codeInput.fill('ABC12');
      assert.equal(await page.getByLabel('Seats', { exact: true }).count(), 0, '加入入口不显示建房设置');
      await page.getByRole('button', { name: '搜索局域网牌桌', exact: true }).click();
      await page.getByText(/系统拒绝了局域网权限/).waitFor();
      await page.getByRole('button', { name: '返回入口', exact: true }).click();
      await page.getByTestId('mode-entry-join-room').click();
      assert.equal(await page.getByPlaceholder('例如 ABC12').inputValue(), '', '重进加入时房间号为空');
      await page.getByRole('button', { name: '返回入口', exact: true }).click();
      await page.getByTestId('mode-entry-solo').click();
      await page.getByLabel('Seats', { exact: true }).selectOption('2');
      await page.getByLabel('Bots', { exact: true }).selectOption('1');
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();
      await page.getByRole('button', { name: 'Fold', exact: true }).waitFor();
      results.push({ name: 'apk-solo-to-lobby-isolated', lobbyDefaults: '3/1', permissionHint: true });
      console.log('PASS apk-solo-to-lobby-isolated: 单机不污染联机大厅，权限拒绝提示可操作，回单人仍可开局');
    } finally {
      await page.close();
    }
  }

  // APK 模拟发现，真实 WebSocket 入座；发现结果须匹配输入的房间号。
  {
    const host = await newPage();
    const guest = await newPage();
    try {
      await host.goto(onlineUrl);
      await host.getByText('状态：在线', { exact: true }).waitFor();
      await host.getByLabel('Bots', { exact: true }).selectOption('0');
      await host.getByRole('button', { name: '创建房间', exact: true }).click();
      const heading = host.getByText(/^房间 [A-Z0-9]+$/);
      await heading.waitFor();
      const code = (await heading.innerText()).split(' ')[1];
      const target = new URL(process.env.WS_URL);
      await installApkRuntime(guest, [
        { host: target.hostname, port: Number(target.port), roomCode: 'WRONG' },
        { host: target.hostname, port: Number(target.port), roomCode: code }
      ]);
      await guest.addInitScript(() => {
        let interruptJoin = true;
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function (data) {
          if (interruptJoin && typeof data === 'string' && JSON.parse(data).type === 'join_room') {
            interruptJoin = false;
            this.close();
            return;
          }
          return send.call(this, data);
        };
      });
      await guest.goto(onlineUrl);
      await guest.getByTestId('mode-entry-join-room').click();
      await guest.getByRole('textbox', { name: '加入房间号' }).fill(code.toLowerCase());
      await guest.getByRole('button', { name: '搜索局域网牌桌' }).click();
      assert.equal(await guest.getByRole('button', { name: /WRONG/ }).count(), 0);
      const matchingRoom = guest.getByRole('button', { name: new RegExp(code) });
      await matchingRoom.click();
      await guest.getByText('连接在确认入座前断开，请重新选择牌桌。').waitFor();
      await matchingRoom.click();
      await guest.getByText('等待房主开始游戏...').waitFor();
      await Promise.all([host.evaluate(watchChips), guest.evaluate(watchChips)]);
      await host.getByRole('button', { name: 'Start Game' }).click();
      const callOrFinish = page => page.getByRole('button', { name: /^Call /, disabled: false });
      const caller = await Promise.any([host, guest].map(async page => {
        await callOrFinish(page).waitFor({ timeout: 8000 });
        return page;
      }));
      assert.deepEqual(await host.evaluate(() => window.__chipFlights), [], 'blinds do not animate');
      assert.deepEqual(await guest.evaluate(() => window.__chipFlights), [], 'blinds do not animate for remote viewers');
      await callOrFinish(caller).click();
      await Promise.all([host, guest].map(page => page.waitForFunction(() => window.__chipFlights.length > 0)));
      const hostFlights = await host.evaluate(() => window.__chipFlights);
      assert.equal(hostFlights.length, 1);
      assert.deepEqual(await guest.evaluate(() => window.__chipFlights), hostFlights, 'both viewers animate the same accepted contribution once');
      await guest.addInitScript(watchChips);
      await guest.reload();
      await guest.getByTestId('mode-entry-resume-session').click();
      await guest.getByText(/已回到原座位/).waitFor();
      assert.deepEqual(await guest.evaluate(() => window.__chipFlights), [], 'the first resumed snapshot does not replay the call');
      results.push({ name: 'apk-discovery-to-seat', matched: true, wsJoined: true });
      console.log('PASS apk-discovery-to-seat: 匹配房间号，选中后实际连接入座');
    } finally {
      await Promise.all([host.close(), guest.close()]);
    }
  }

  // 4) APK 已有会话：入口优先「继续牌桌」，并把连接目标指向原房主地址。
  {
    const page = await newPage();
    const wsUrl = process.env.WS_URL;
    try {
      await installApkRuntime(page);
      await page.addInitScript(url => {
        localStorage.setItem('texaspoker.online.session.v1', JSON.stringify({
          code: 'ABC12', playerId: 7, sessionId: 'seeded-session-id', wsUrl: url
        }));
      }, wsUrl);
      await page.goto(onlineUrl);
      await page.getByTestId('mode-entry').waitFor();
      const resume = page.getByTestId('mode-entry-resume-session');
      await resume.waitFor();
      assert.match(await resume.innerText(), /ABC12/, '继续牌桌要显示原房间号');
      assert.equal(await resume.getAttribute('data-recommended'), 'true', '有可恢复会话时优先推荐继续');
      await resume.click();
      // 连的是播种的房主地址；该会话在服务端不存在，因此按「会话过期」回到大厅并给出提示。
      await page.getByPlaceholder('例如 ABC12').waitFor({ timeout: 20_000 });
      // 房间不存在走 `reason: 'room_ended'`，界面统一用 `describeRoomEnd` 的文案
      // （「原桌已结束。请用房主的新房间号或新链接加入新桌。」）。这里匹配语义而不是
      // 逐字文案：房间结束/凭据失效都必须把玩家带回大厅并说明原因。
      await page.getByText(/原桌已结束|失效|过期|重新建房|不存在/).first().waitFor({ timeout: 10_000 });
      results.push({ name: 'apk-resume-session', preferred: true, target: wsUrl });
      console.log('PASS apk-resume-session: 已有会话优先恢复并连到原房主地址');
    } finally {
      await page.close();
    }
  }

  // 5) 浏览器（在线页面，无 Capacitor）：不得出现 APK 入口，直接进联机大厅，并能真实建房开局。
  {
    const page = await newPage();
    try {
      await page.goto(onlineUrl);
      await page.getByText('状态：在线', { exact: true }).waitFor();
      assert.equal(await page.getByTestId('mode-entry').count(), 0, '浏览器不应出现 APK 专属入口');
      assert.equal(await page.getByRole('button', { name: '返回入口', exact: true }).count(), 0);
      await page.getByRole('button', { name: '创建房间', exact: true }).click();
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();
      await page.getByRole('button', { name: 'Fold', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Fold', exact: true }).click();
      await settlement(page).waitFor({ timeout: 20_000 });
      results.push({ name: 'browser-online-unchanged', picker: false, settle: true });
      console.log('PASS browser-online-unchanged: 无入口页，直接进联机大厅并完成一手');
    } finally {
      await page.close();
    }
  }

  // 4) 浏览器单机页面（VITE_GAME_MODE=solo）：直接进单机，且能打完一手。
  {
    const page = await newPage();
    try {
      await page.addInitScript(() => {
        window.__decodedChipSound = false;
        window.__chipSounds = 0;
        const originalDecode = AudioContext.prototype.decodeAudioData;
        AudioContext.prototype.decodeAudioData = async function (...args) {
          const buffer = await originalDecode.apply(this, args);
          window.__decodedChipSound = true;
          return buffer;
        };
        const originalStart = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (...args) {
          window.__chipSounds++;
          return originalStart.apply(this, args);
        };
      });
      await page.goto(soloUrl);
      await page.getByText('单机模式', { exact: true }).waitFor();
      assert.equal(await page.getByTestId('mode-entry').count(), 0, '浏览器单机也不出现入口页');
      await page.getByLabel('Seats', { exact: true }).selectOption('2');
      await page.getByLabel('Bots', { exact: true }).selectOption('1');
      await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();
      await page.evaluate(watchChips);
      await page.waitForFunction(() => window.__decodedChipSound);
      await page.getByRole('button', { name: /^Call /, disabled: false }).click();
      await page.waitForFunction(() => window.__chipFlights.includes(0) && window.__chipSounds > 0);
      assert.equal(await page.evaluate(() => window.__chipFlights.filter(id => id === 0).length), 1);
      await page.getByRole('button', { name: 'Fold', exact: true, disabled: false }).or(settlement(page)).first().waitFor();
      if (!(await settlement(page).isVisible())) await page.getByRole('button', { name: 'Fold', exact: true }).click();
      await settlement(page).waitFor({ timeout: 20_000 });
      await page.screenshot({ path: `${output}/browser-solo.png` });
      results.push({ name: 'browser-solo-unchanged', picker: false, settle: true });
      console.log('PASS browser-solo-unchanged: 直进单机并完成一手');
    } finally {
      await page.close();
    }
  }

  assert.deepEqual(errors, [], '模式入口场景无浏览器报错');
} finally {
  await fs.writeFile(`${output}/results.json`, JSON.stringify({ results, errors }, null, 2));
  await browser.close();
}
