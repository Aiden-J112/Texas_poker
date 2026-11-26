import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';

const output = process.env.RESPONSIVE_OUTPUT || 'output/playwright/responsive';
const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });
const results = [], errors = [];
await fs.mkdir(output, { recursive: true });

async function reachable(locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.evaluate(element => {
    const r = element.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { x: r.x, y: r.y, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight,
      hit: hit === element || element.contains(hit) };
  });
  assert(box.x >= -1 && box.y >= -1 && box.x + box.width <= box.vw + 1 && box.y + box.height <= box.vh + 1, JSON.stringify(box));
  assert(box.hit, JSON.stringify(box));
  assert(box.width >= 44 && box.height >= 44, 'recovery and next-hand buttons remain touch targets');
}

try {
  for (const viewport of [{ width: 375, height: 667 }, { width: 667, height: 375 }]) {
    for (const [mode, value] of [['solo', 0.9], ['solo', 0.999999], ['online', 0.999999]]) {
      const page = await browser.newPage({ viewport });
      const name = `${mode}-${value}-${viewport.width}x${viewport.height}-terminal`;
      const sent = [], states = [];
      page.on('pageerror', error => errors.push(String(error)));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.addInitScript(randomValue => { Math.random = () => randomValue; }, value);
      page.on('websocket', socket => {
        socket.on('framesent', ({ payload }) => sent.push(JSON.parse(String(payload))));
        socket.on('framereceived', ({ payload }) => {
          const message = JSON.parse(String(payload));
          if (message.type === 'game_state') states.push(message.state);
        });
      });
      const random = Math.random;
      try {
        await page.goto(mode === 'solo' ? process.env.SOLO_URL : process.env.ONLINE_URL);
        if (mode === 'online') {
          await page.getByText('状态：在线', { exact: true }).waitFor();
          await page.getByRole('button', { name: '创建房间', exact: true }).click();
        }
        const configure = async () => {
          await page.getByLabel('Seats', { exact: true }).selectOption('2');
          await page.getByLabel('Bots', { exact: true }).selectOption('1');
          await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
        };
        await configure();
        // Local process randomness controls the existing server startup seam;
        // the production WebSocket protocol never accepts a seed or stacks.
        Math.random = () => value;
        await page.getByRole('button', { name: 'Start Game', exact: true }).click();
        await page.getByRole('button', { name: 'All In', exact: true }).click();
        await page.getByRole('button', { name: 'Raise', exact: true }).click();
        const settlement = page.getByRole('region', { name: '本手结算', exact: true });
        await settlement.waitFor({ timeout: 20000 });
        const next = page.getByRole('button', { name: '下一手', exact: true });
        assert(await next.isDisabled(), 'only one funded seat disables next hand');
        await reachable(next);
        // 牌面快照必须与 DOM 插入顺序无关：整页 `getByRole('img')` 拍到的是一维顺序，
        // 结算期只要重排一次（内容没变）就会误报。改为「按座位分组 + 座位名排序」，
        // 只断言内容是否变化，不断言节点先后。
        const readCards = async () => page.evaluate(() => {
          const cardLabel = /^(牌背|[2-9TJQKA] [♠♥♦♣])$/;
          const labelsIn = root => Array.from(root.querySelectorAll('[role="img"]'))
            .map(node => node.getAttribute('aria-label'))
            .filter(label => label && cardLabel.test(label));
          const seats = Array.from(document.querySelectorAll('[role="group"]'))
            .map(group => ({
              seat: (group.getAttribute('aria-label') ?? '').replace(/，筹码.*$/, ''),
              cards: labelsIn(group)
            }))
            .filter(entry => entry.cards.length > 0)
            .sort((a, b) => a.seat.localeCompare(b.seat, 'zh-Hans-CN'));
          const community = document.querySelector('.poker-community-cards');
          return { seats, community: community ? labelsIn(community) : [] };
        });
        const readResult = async () => ({
          seats: await page.getByRole('group', { name: /，筹码/ }).evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
          settlement: await settlement.innerText(),
          cards: await readCards()
        });
        const before = await readResult();
        assert(before.seats.some(text => text.includes('筹码 0')), 'busted seat remains visible');
        assert.match(before.settlement, /至少两名有筹码/);
        await page.waitForTimeout(800);
        assert.deepEqual(await readResult(), before, 'terminal result stays intact');
        const recovery = page.getByRole('button', { name: mode === 'solo' ? '重新配置' : '返回大厅', exact: true });
        await reachable(recovery);
        await page.screenshot({ path: `${output}/${name}.png` });
        await recovery.click();
        if (mode === 'online') {
          await page.getByRole('button', { name: '创建房间', exact: true }).waitFor();
          assert(sent.some(message => message.type === 'leave_room'));
          await page.getByRole('button', { name: '创建房间', exact: true }).click();
        }
        await configure();
        const start = page.getByRole('button', { name: 'Start Game', exact: true });
        assert(await start.isEnabled());
        await start.click();
        await page.getByRole('button', { name: 'Fold', exact: true }).waitFor();
        const recovered = await page.getByRole('group', { name: /，筹码/ }).allTextContents();
        assert.equal(recovered.some(text => /筹码已用完/.test(text)), false, 'new table restores initial buy-in');
        await page.getByRole('button', { name: 'Fold', exact: true }).click();
        await settlement.waitFor({ timeout: 20000 });
        assert(await next.isEnabled());
        await reachable(next);
        await next.click();
        await page.getByRole('button', { name: 'Fold', exact: true }).waitFor();
        const visible = async () => ({
          cards: await page.getByLabel('我的手牌', { exact: true }).getByRole('img').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
          seats: await page.getByRole('group', { name: /，筹码/ }).evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
          actor: await page.getByRole('status', { name: '当前行动者', exact: true }).innerText(),
          wire: states.at(-1)
        });
        const beforeRotation = await visible();
        const requestCount = sent.filter(message => ['create_room', 'join_room', 'start_game'].includes(message.type)).length;
        await page.setViewportSize({ width: viewport.height, height: viewport.width });
        assert.deepEqual(await visible(), beforeRotation, 'ordinary next hand survives rotation without changing cards, chips, actor or connection');
        assert.equal(sent.filter(message => ['create_room', 'join_room', 'start_game'].includes(message.type)).length, requestCount);
        results.push({ name, terminal: true, recovered: true, nextHandRotation: true, seats: before.seats });
        console.log(`PASS ${name}: terminal preserves result, recovery opens a table, next hand survives rotation`);
      } finally { Math.random = random; await page.close(); }
    }
  }
  assert.deepEqual(errors, [], 'terminal browser scenarios have no console/runtime errors');
} finally {
  await fs.writeFile(`${output}/terminal-results.json`, JSON.stringify({ results, errors }, null, 2));
  await browser.close();
}
