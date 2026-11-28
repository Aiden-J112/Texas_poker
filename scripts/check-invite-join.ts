import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { createPokerServer } from '../server/createPokerServer';

/**
 * #56 邀请直入的浏览器层证据。
 *
 * 房主分享的二维码与「复制链接」都指向 `/?room=<房间号>`。这里用同一个
 * 联机服务同时扮演房主网页与邀请地址，验证玩家真正会走的路径：
 * 打开邀请 → 直接入座（不点「加入房间」）→ 刷新或重复打开恢复原座位；
 * 房间不存在／已满／已开局时给出可继续操作的提示，手动加入与普通地址仍可用。
 *
 * 每个玩家一个浏览器上下文（= 一台设备）：localStorage 不跨上下文共享，
 * 因此「同一台手机再打开一次邀请」用同一上下文的新页面来模拟。
 *
 * 原生 NSD 与真机扫码不在本脚本范围，见 docs/android-apk。
 */
const output = process.env.INVITE_JOIN_OUTPUT || 'output/playwright/invite-join';
await fs.mkdir(output, { recursive: true });
const poker = createPokerServer({ stageTransitionDelayMs: 25 });

const SESSION_KEY = 'texaspoker.online.session.v1';

const readSession = (page: Page) => page.evaluate(key =>
  JSON.parse(localStorage.getItem(key) ?? 'null') as {
    code: string;
    playerId: number;
    sessionId: string;
    wsUrl?: string;
  } | null, SESSION_KEY);

const inviteUrl = (base: string, code: string) => `${base}?room=${code}`;

const roomHeading = (page: Page, code: string) => page.getByText(`房间 ${code}`, { exact: true });

const resumedNotice = (page: Page) =>
  page.getByText('已回到原座位，从下一手可参加的牌开始。').waitFor();

const NEXT_STEPS = /可以手动输入房间号加入，或向房主索取新邀请链接/;

/**
 * 一台设备 = 一个浏览器上下文。
 *
 * localStorage 不跨上下文共享，所以「同一台手机再打开一次邀请」
 * 必须用同一上下文的新页面来模拟。
 */
async function openDevice(browser: Browser, errors: string[]): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => errors.push(error.message));
  return { context, page };
}

/** 房主：打开普通地址，建房并返回房间号。 */
async function hostRoom(page: Page, url: string, options: { bots?: number; seats?: number } = {}) {
  await page.goto(url);
  await page.getByText('状态：在线', { exact: true }).waitFor();
  if (options.seats) await page.getByLabel('Seats', { exact: true }).selectOption(String(options.seats));
  if (options.bots !== undefined) await page.locator('#bot-count').selectOption(String(options.bots));
  await page.getByRole('button', { name: '创建房间' }).click();
  await page.getByRole('button', { name: '复制房间号' }).waitFor();
  const hosted = await readSession(page);
  assert.ok(hosted, '房主建房后应保存会话');
  return hosted.code;
}

/** 房主侧的座位数：只数「当前玩家：」后面的名字，不看提示文案。 */
async function seatCountOnHost(page: Page): Promise<number> {
  const roster = await page.getByText(/当前玩家：/).textContent();
  const names = (roster ?? '').replace('当前玩家：', '').trim();
  return names && names !== '等待加入' ? names.split(' / ').length : 0;
}

try {
  await new Promise<void>(resolve => poker.server.listen(0, '127.0.0.1', resolve));
  const address = poker.server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/`;
  const wsUrl = `ws://127.0.0.1:${address.port}/ws`;
  const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });
  const errors: string[] = [];

  try {
    // 1) 邀请直入：打开带房间号的链接即入座，不需要点「加入房间」。
    {
      const host = await openDevice(browser, errors);
      const guest = await openDevice(browser, errors);
      try {
        const code = await hostRoom(host.page, base, { bots: 0 });
        await guest.page.goto(inviteUrl(base, code));
        await roomHeading(guest.page, code).waitFor();
        await guest.page.getByText('等待房主开始游戏...').waitFor();
        const seated = await readSession(guest.page);
        assert.ok(seated, '邀请直入后应保存会话');
        assert.equal(seated.code, code);
        assert.equal(seated.wsUrl, wsUrl, '会话要记住房主地址，刷新才能回原座位');
        assert.equal(
          new URL(guest.page.url()).searchParams.get('room'),
          null,
          '入座后要清掉地址栏里的邀请参数，刷新不再重复入座'
        );
        await host.page.getByText(/当前玩家：/).waitFor();
        await guest.page.screenshot({ path: path.join(output, 'invite-seated.png') });

        // 2) 刷新同一页：有本机同房同址的会话，恢复原座位而不是新建座位。
        await guest.page.reload();
        await resumedNotice(guest.page);
        await roomHeading(guest.page, code).waitFor();
        const resumed = await readSession(guest.page);
        assert.ok(resumed);
        assert.equal(resumed.playerId, seated.playerId, '刷新后必须回到原座位');
        assert.notEqual(resumed.sessionId, seated.sessionId, '重连凭据每次轮换');

        // 3) 同一台设备连续打开三个标签页——复审 P2 的复现路径。
        //    第 2 页接管座位后，第 1 页手里的凭据就轮换过期了。它重连被拒时
        //    不能删掉共享存储里第 2 页刚换到的新凭据，否则第 3 页会重新占一个座位
        //    （复现时的玩家 ID：2 → 2 → 5，修复后必须始终是同一个）。
        const second = await guest.context.newPage();
        let third: Page | null = null;
        try {
          await second.goto(inviteUrl(base, code));
          await resumedNotice(second);
          assert.equal((await readSession(second))?.playerId, seated.playerId, '第二个标签页应回到原座位');
          // 第 1 页被接管：说明情况，且不能动共享凭据。
          await guest.page.getByText(/这个座位已在另一个标签页继续/).waitFor();

          third = await guest.context.newPage();
          await third.goto(inviteUrl(base, code));
          await resumedNotice(third);
          assert.equal(
            (await readSession(third))?.playerId,
            seated.playerId,
            '第三个标签页必须回到原座位，而不是新占一个座位'
          );
          // 房主侧只能看到房主 + 1 名客人：座位上没有多出第三个人。
          assert.equal(await seatCountOnHost(host.page), 2, '房主侧应只有 2 个座位');
        } finally {
          await Promise.all([second.close(), guest.page.close()]);
        }
        assert.ok(third);
        // 收尾用第三个标签页继续：它持有当前有效凭据。
        await third.reload();
        await resumedNotice(third);
        await host.page.getByRole('button', { name: 'Start Game' }).and(host.page.locator(':enabled')).waitFor();
        // 4) 同桌打完一手，确认邀请入座的是真实座位而不是只显示了大厅。
        //    谁先行动由牌局决定，因此对两端都等「可点的 Fold」，再由能行动的一端弃牌。
        await host.page.getByRole('button', { name: 'Start Game' }).and(host.page.locator(':enabled')).click();
        const foldable = (page: Page) => page.getByRole('button', { name: 'Fold', exact: true })
          .and(page.locator(':enabled'));
        const actor = await Promise.any([host.page, third].map(async page => {
          await foldable(page).waitFor({ timeout: 20_000 });
          return page;
        }));
        await foldable(actor).click();
        await host.page.getByRole('region', { name: '本手结算' }).waitFor({ timeout: 20_000 });
        await third.getByRole('region', { name: '本手结算' }).waitFor({ timeout: 20_000 });
        console.log('PASS invite-seat: 邀请直入、刷新与三个标签页重复打开都回到同一座位，并同桌打完一手');
      } finally {
        await Promise.all([host.context.close(), guest.context.close()]);
      }
    }

    // 5) 回执延迟顺序（复审 P2）：第二页已被服务端接管，但它的 `session_resumed`
    //    还没送达、新凭据尚未写回本机时，第一页就被拒。此时存储里仍是旧凭据——
    //    如果据此删除，第二页即将写回的那一份就没了，第三页会新占一个座位。
    //    做法：拦下第二页的 `session_resumed` 暂不转发，等第一页先被拒，再放行。
    {
      const host = await openDevice(browser, errors);
      const guest = await openDevice(browser, errors);
      let releaseResume: (() => void) | null = null;
      try {
        const code = await hostRoom(host.page, base, { bots: 0 });
        await guest.page.goto(inviteUrl(base, code));
        await roomHeading(guest.page, code).waitFor();
        const seated = await readSession(guest.page);
        assert.ok(seated);

        const second = await guest.context.newPage();
        try {
          // 只拦这一页：把它的 session_resumed 扣在手里。
          await second.routeWebSocket(/\/ws$/, ws => {
            const server = ws.connectToServer();
            ws.onMessage(message => server.send(message));
            server.onMessage(message => {
              const parsed = JSON.parse(message.toString());
              if (parsed.type === 'session_resumed') {
                // 服务端已经接管座位，但客户端还没拿到新凭据。
                releaseResume = () => ws.send(message);
                return;
              }
              ws.send(message);
            });
          });
          await second.goto(inviteUrl(base, code));
          // 第一页此刻被拒：它手里的旧凭据已因第二页接管而轮换。
          await guest.page.getByText(/重连凭据已失效|已在另一个标签页继续/).waitFor({ timeout: 20_000 });
          // 关键断言：第二页还没写回新凭据，但旧凭据不能被删掉。
          assert.equal(
            (await readSession(second))?.sessionId,
            seated.sessionId,
            '回执延迟期间本机存储应仍是旧凭据（新凭据还没写回）'
          );
          // 放行回执：第二页写入新凭据。
          assert.ok(releaseResume, '应当拦到第二页的 session_resumed');
          releaseResume!();
          await resumedNotice(second);
          // 第三页必须回到原座位，而不是新占一个。
          const third = await guest.context.newPage();
          try {
            await third.goto(inviteUrl(base, code));
            await resumedNotice(third);
            assert.equal((await readSession(third))?.playerId, seated.playerId, '回执延迟后第三页仍须回到原座位');
            assert.equal(await seatCountOnHost(host.page), 2, '回执延迟后房主侧仍只有 2 个座位');
          } finally {
            await third.close();
          }
          console.log('PASS invite-resume-race: 恢复回执延迟时，后续标签页仍回到同一座位');

          // The next page disappears before its rotated credential reaches localStorage.
          await second.close();
          const savedBeforeLoss = await readSession(guest.page);
          assert.ok(savedBeforeLoss);
          const interrupted = await guest.context.newPage();
          try {
            let receivedResume: () => void = () => {};
            const resumeSent = new Promise<void>(resolve => { receivedResume = resolve; });
            await interrupted.routeWebSocket(/\/ws$/, ws => {
              const server = ws.connectToServer();
              server.onMessage(message => {
                if (JSON.parse(message.toString()).type === 'session_resumed') {
                  receivedResume();
                } else {
                  ws.send(message);
                }
              });
            });
            await interrupted.goto(inviteUrl(base, code));
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([resumeSent, new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('未收到待丢弃的重连回执')), 5000);
              })]);
            } finally {
              clearTimeout(timer);
            }
            assert.equal((await readSession(guest.page))?.sessionId, savedBeforeLoss.sessionId);
          } finally {
            await interrupted.close();
          }
          await host.page.getByText(/当前玩家：.*掉线/).waitFor();
          await guest.page.getByRole('button', { name: '加入房间', exact: true }).click();
          await resumedNotice(guest.page);
          assert.equal((await readSession(guest.page))?.playerId, seated.playerId);
          assert.equal(await seatCountOnHost(host.page), 2, '丢回执后手动恢复不能新增座位');
          console.log('PASS invite-lost-resume: 回执丢失并断开后，旧页手动回到原座位');

        } finally {
          await second.close();
        }
      } finally {
        await Promise.all([host.context.close(), guest.context.close()]);
      }
    }

    // 6) 房间不存在：给出可继续操作的提示，手动加入入口仍在。
    {
      const guest = await openDevice(browser, errors);
      try {
        await guest.page.goto(inviteUrl(base, 'ZZZZZ'));
        await guest.page.getByText(/这桌已不存在或已结束（房间 ZZZZZ）/).waitFor();
        await guest.page.getByText(NEXT_STEPS).waitFor();
        assert.equal(new URL(guest.page.url()).searchParams.get('room'), null, '失败后也要清掉失效邀请');
        // 房间号留在输入框里，玩家可以直接重试或改成正确的号码。
        assert.equal(await guest.page.getByPlaceholder('例如 ABC12').inputValue(), 'ZZZZZ');
        await guest.page.getByRole('button', { name: '加入房间' }).waitFor();
        await guest.page.screenshot({ path: path.join(output, 'invite-room-missing.png') });
        console.log('PASS invite-room-missing: 提示可手动加入，房间号保留');
      } finally {
        await guest.context.close();
      }
    }

    // 7) 房间已满与已开局：两种原因要分开说，且都能换新邀请。
    {
      const host = await openDevice(browser, errors);
      const first = await openDevice(browser, errors);
      try {
        // 2 座 0 电脑：房主 + 1 名客人即满。
        const code = await hostRoom(host.page, base, { seats: 2, bots: 0 });
        await first.page.goto(inviteUrl(base, code));
        await roomHeading(first.page, code).waitFor();

        const late = await openDevice(browser, errors);
        try {
          await late.page.goto(inviteUrl(base, code));
          await late.page.getByText(/这桌已满（房间/).waitFor();
          await late.page.getByText(NEXT_STEPS).waitFor();
        } finally {
          await late.context.close();
        }

        // 已开局：参与名单锁定，邀请入座必须被拒绝并说明原因。
        await host.page.getByRole('button', { name: 'Start Game' }).click();
        await first.page.getByRole('button', { name: 'Fold', exact: true }).waitFor({ timeout: 20_000 });
        const during = await openDevice(browser, errors);
        try {
          await during.page.goto(inviteUrl(base, code));
          await during.page.getByText(/这桌已开局，参与名单保持不变（房间/).waitFor();
          await during.page.getByText(NEXT_STEPS).waitFor();
        } finally {
          await during.context.close();
        }
        await host.page.screenshot({ path: path.join(output, 'invite-full-and-started.png') });
        console.log('PASS invite-full-and-started: 已满与已开局分别提示，均可继续操作');
      } finally {
        await Promise.all([host.context.close(), first.context.close()]);
      }
    }

    // 8) 普通房主网页地址不带邀请：仍手动输号加入，行为不变。
    {
      const host = await openDevice(browser, errors);
      const guest = await openDevice(browser, errors);
      try {
        const code = await hostRoom(host.page, base, { bots: 0 });
        await guest.page.goto(base);
        await guest.page.getByText('状态：在线', { exact: true }).waitFor();
        assert.equal(await guest.page.getByPlaceholder('例如 ABC12').inputValue(), '', '普通地址不预置房间号');
        assert.equal(await guest.page.getByText(/这桌/).count(), 0, '普通地址不应出现邀请失败提示');
        await guest.page.getByPlaceholder('例如 ABC12').fill(code);
        await guest.page.getByRole('button', { name: '加入房间' }).click();
        await roomHeading(guest.page, code).waitFor();
        console.log('PASS plain-host-url: 普通地址仍手动输号加入');
      } finally {
        await Promise.all([host.context.close(), guest.context.close()]);
      }
    }

    assert.deepEqual(errors, [], '邀请场景无浏览器运行时报错');
    console.log('邀请直入浏览器回归通过。');
  } finally {
    await browser.close();
  }
} finally {
  await poker.close();
}
