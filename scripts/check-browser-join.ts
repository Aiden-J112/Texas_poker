import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { createPokerServer } from '../server/createPokerServer';

const output = process.env.BROWSER_JOIN_OUTPUT || 'output/playwright/browser-join';
await fs.mkdir(output, { recursive: true });
const poker = createPokerServer({ stageTransitionDelayMs: 25 });

const readSession = (page: Page) => page.evaluate(() =>
  JSON.parse(localStorage.getItem('texaspoker.online.session.v1') ?? 'null') as {
    code: string;
    playerId: number;
    sessionId: string;
  } | null
);

async function openLobby(page: Page, url: string) {
  await page.goto(url);
  await page.getByText('状态：在线', { exact: true }).waitFor();
}

async function join(page: Page, url: string, name: string, code: string) {
  await openLobby(page, url);
  await page.getByPlaceholder('输入昵称').fill(name);
  await page.getByPlaceholder('例如 ABC12').fill(code);
  await page.getByRole('button', { name: '加入房间' }).click();
  await page.getByText(`房间 ${code}`, { exact: true }).waitFor();
}

const action = (page: Page, name: string | RegExp) =>
  page.locator('.poker-action-zone').getByRole('button', { name, exact: typeof name === 'string' });
const ownCards = (page: Page) => page.locator('.poker-hand-cards').getByRole('img');

try {
  await new Promise<void>(resolve => poker.server.listen(0, '127.0.0.1', resolve));
  const address = poker.server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/`;
  const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });
  const errors: string[] = [];

  try {
    const host = await browser.newPage();
    const guestContext = await browser.newContext();
    const guest = await guestContext.newPage();
    const third = await browser.newPage();
    for (const page of [host, guest, third]) {
      page.setDefaultTimeout(12_000);
      page.on('pageerror', error => errors.push(error.message));
    }

    await openLobby(host, url);
    await host.getByPlaceholder('输入昵称').fill('房主');
    await host.locator('#bot-count').selectOption('0');
    await host.getByRole('button', { name: '创建房间' }).click();
    await host.getByRole('button', { name: '复制房间号' }).waitFor();
    const hosted = await readSession(host);
    assert.ok(hosted);
    const { code } = hosted;

    await join(guest, url, '掉线访客', code);
    await join(third, url, '在线访客', code);
    await host.getByText(/当前玩家：.*掉线访客.*在线访客/).waitFor();
    const before = await readSession(guest);
    assert.ok(before);
    await guest.screenshot({ path: path.join(output, 'browser-join.png') });

    // 关闭客人页面模拟传输断开，保留同一浏览器的会话存储。
    await guest.close();
    await host.getByText(/当前玩家：.*掉线访客（掉线）/).waitFor();
    await host.getByRole('button', { name: 'Start Game' }).click();
    const offline = host.getByRole('group', { name: '掉线访客，筹码 1000' });
    await offline.getByText('掉线 · 保留座位').waitFor();
    await ownCards(host).nth(1).waitFor();
    await ownCards(third).nth(1).waitFor();

    // 只剩两人在线。房主跟注，客人加注，同一街再次轮到房主时必须接受第二次跟注。
    await action(host, /^Call /).click();
    await action(third, 'Raise').click();
    await action(host, /^Call /).click();
    await host.locator('.poker-game[data-stage="flop"]').waitFor();
    await third.locator('.poker-game[data-stage="flop"]').waitFor();

    const restored = await guestContext.newPage();
    restored.setDefaultTimeout(12_000);
    restored.on('pageerror', error => errors.push(error.message));
    await restored.goto(url);
    await restored.getByText('已回到原座位，从下一手可参加的牌开始。').waitFor();
    await restored.locator('.poker-game[data-stage="flop"]').waitFor();
    const after = await readSession(restored);
    assert.ok(after);
    assert.equal(after.playerId, before.playerId);
    assert.notEqual(after.sessionId, before.sessionId);
    assert.equal(await ownCards(restored).count(), 0);
    await host.screenshot({ path: path.join(output, 'host-view.png') });
    await restored.screenshot({ path: path.join(output, 'guest-resumed.png') });

    await action(third, 'Fold').click();
    await host.getByRole('region', { name: '本手结算' }).waitFor();
    await host.getByRole('button', { name: '下一手' }).click();
    await ownCards(restored).nth(1).waitFor();

    await restored.getByRole('button', { name: '返回大厅' }).click();
    await restored.getByRole('button', { name: '创建房间' }).waitFor();
    assert.equal(await readSession(restored), null);
    await restored.getByRole('button', { name: '创建房间' }).click();
    await restored.getByRole('button', { name: '复制房间号' }).waitFor();
    assert.notEqual((await readSession(restored))?.code, code);

    await host.reload();
    await third.getByRole('button', { name: '创建房间' }).waitFor();
    assert.equal(await readSession(third), null);
    assert.deepEqual(errors, []);
    console.log('正式界面通过：同源加入、掉线保座、同街再次行动、重连参与下一手、离桌后再建房、房主刷新关桌。');
  } finally {
    await browser.close();
  }
} finally {
  await poker.close();
}
