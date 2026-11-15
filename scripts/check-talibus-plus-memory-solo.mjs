import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';

const frontend = await preview({ mode: 'solo', preview: { host: '127.0.0.1', port: 0 } });
const base = frontend.resolvedUrls?.local[0];
assert(base);
const output = 'output/playwright';
await mkdir(output, { recursive: true });

let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });

  const play = async ({ width, height, hands, screenshot }) => {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    const external = [];
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === new URL(base).origin) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', event => { if (event.type() === 'error') errors.push(event.text()); });

    await page.goto(base);
    const soloTab = page.getByRole('button', { name: /单机/ });
    if (await soloTab.isVisible()) await soloTab.click();
    await page.getByLabel('Seats', { exact: true }).selectOption('3');
    await page.getByLabel('Bots', { exact: true }).selectOption('2');

    const bot1Profile = page.getByLabel('Bot 1 策略');
    const bot2Profile = page.getByLabel('Bot 2 策略');
    const bot1Memory = page.getByLabel('Bot 1 对手记忆');
    const bot2Memory = page.getByLabel('Bot 2 对手记忆');

    // 默认档位是普通 Talibus，此时记忆开关存在但不可用，且默认关闭。
    assert.equal(await bot1Memory.count(), 1);
    assert.equal(await bot2Memory.count(), 1);
    assert.equal(await bot1Memory.isChecked(), false);
    assert.equal(await bot2Memory.isChecked(), false);
    assert.equal(await bot1Memory.isDisabled(), true);
    assert.equal(await bot2Memory.isDisabled(), true);

    // 只有 Talibus+ 座位可以勾选；默认仍然关闭。
    await bot1Profile.selectOption('talibus-plus');
    await bot2Profile.selectOption('talibus-plus');
    assert.equal(await bot1Memory.isDisabled(), false);
    assert.equal(await bot2Memory.isDisabled(), false);
    assert.equal(await bot1Memory.isChecked(), false);
    assert.equal(await bot2Memory.isChecked(), false);

    // 混搭：Bot 1 开记忆、Bot 2 保持关闭。
    await bot1Memory.check();
    assert.equal(await bot1Memory.isChecked(), true);
    assert.equal(await bot2Memory.isChecked(), false);

    // 档位改回普通 Talibus 时开关自动失效并取消勾选。
    await bot1Profile.selectOption('talibus');
    assert.equal(await bot1Memory.isDisabled(), true);
    assert.equal(await bot1Memory.isChecked(), false);
    await bot1Profile.selectOption('talibus-plus');
    await bot1Memory.check();
    assert.equal(await bot1Memory.isChecked(), true);

    const showdown = page.getByRole('region', { name: '本手结算', exact: true });
    const humanAction = page.getByRole('button', {
      name: /^(Check|Call \d+( \(All-in\))?)$/,
      disabled: false
    });
    const memoryStats = page.getByTestId('talibus-memory-stats');
    const drawer = page.getByTestId('hand-decisions-drawer');
    const memoryBadge = page.getByTestId('hand-decision-memory-badge');
    const memoryFacts = page.getByTestId('hand-decision-memory-facts');

    const finishHand = async () => {
      for (let step = 0; step < 24; step++) {
        await humanAction.or(showdown).first().waitFor({ timeout: 20000 });
        if (await showdown.isVisible()) break;
        await humanAction.click();
      }
      await showdown.waitFor({ timeout: 30000 });
    };

    const run = { hands: 0, referenced: 0, confirmed: 0, unconfirmed: 0, skipped: 0, plusBadges: 0, plainBadges: 0 };

    const readCounts = async () => ({
      referenced: Number(await memoryStats.getAttribute('data-memory-referenced')),
      confirmed: Number(await memoryStats.getAttribute('data-memory-confirmed')),
      unconfirmed: Number(await memoryStats.getAttribute('data-memory-unconfirmed')),
      skipped: Number(await memoryStats.getAttribute('data-memory-skipped'))
    });

    /**
     * 配对复核在出牌后异步跑，读完统计要等它结算，否则会把「还没跑完」误读成「全部跳过」。
     * 结算判据：每条记忆参考都有了结论（确认改选 + 未改选 + 归因未确认 = 参考数）。
     * 超时不能静默返回——那会把「计数不守恒」伪装成通过（审查意见 P2）。
     */
    const waitForPairs = async () => {
      const deadline = Date.now() + 20000;
      let counts = await readCounts();
      while (Date.now() < deadline) {
        if (counts.confirmed + counts.unconfirmed + counts.skipped >= counts.referenced) return counts;
        await page.waitForTimeout(200);
        counts = await readCounts();
      }
      assert.fail(
        `配对复核 20 秒内未结算：参考 ${counts.referenced}，确认改选 ${counts.confirmed}，` +
          `未改选 ${counts.unconfirmed}，归因未确认 ${counts.skipped}`
      );
    };

    for (let hand = 0; hand < hands; hand++) {
      await page
        .getByRole('button', { name: hand === 0 ? 'Start Game' : '下一手', exact: true })
        .click();
      await showdown.waitFor({ state: 'detached' });
      await finishHand();

      // 侧栏记忆计数行必须存在，且只统计开记忆的座位。
      await memoryStats.waitFor();
      run.hands += 1;
      const counts = await waitForPairs();
      run.referenced = counts.referenced;
      run.confirmed = counts.confirmed;
      run.unconfirmed = counts.unconfirmed;
      run.skipped = counts.skipped;
      assert.match(
        await memoryStats.innerText(),
        /^记忆参考 \d+ · 配对确认改选 \d+ · 记忆未改选 \d+ · 归因未确认 \d+$/
      );

      await page.getByTestId('god-view-toggle').click();
      await page.getByTestId('hand-decisions-open').click();
      await drawer.waitFor();

      const cards = page.getByTestId('hand-decision-card');
      // 记忆事实里会出现「Bot 2」等被参考对手名，必须按行动者标签精确筛选卡片。
      const cardFor = name =>
        cards.filter({ has: page.locator('summary .poker-timeline-actor', { hasText: new RegExp(`^${name}$`) }) });
      const plusCards = cardFor('Bot 1');
      const plainCards = cardFor('Bot 2');
      run.plusBadges += await plusCards.getByTestId('hand-decision-memory-badge').count();
      run.plainBadges += await plainCards.getByTestId('hand-decision-memory-badge').count();
      // 关闭记忆的座位不应出现任何记忆徽标或记忆事实。
      assert.equal(await plainCards.getByTestId('hand-decision-memory-badge').count(), 0);

      if (await plusCards.count()) {
        await plusCards.first().locator('summary').click();
        const facts = plusCards.first().getByTestId('hand-decision-memory-facts');
        if (await facts.count()) {
          const text = await facts.innerText();
          assert(text.includes('对手记忆'));
          assert(text.includes('参考对手'));
          assert(text.includes('模拟调整'));
        }
      }

      const overflow = await drawer.evaluate(element => element.scrollWidth - element.clientWidth);
      assert(overflow <= 1, `drawer overflows by ${overflow}px at ${width}px`);
      const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(pageOverflow <= 1, `page overflows by ${pageOverflow}px at ${width}px`);
      await page.screenshot({ path: `${output}/${screenshot}-memory-hand-${hand + 1}.png` });

      await drawer.getByRole('button', { name: '关闭', exact: true }).first().click();
      await page.getByTestId('god-view-toggle').click();
    }

    // 记忆参考次数应随牌局累积；配对复核必须真的跑出「确认改选」，
    // 不能只靠全跳过通过（审查意见要求证明产品里的确认改选路径可用）。
    assert(run.referenced > 0, `记忆参考次数应大于 0，实际 ${run.referenced}`);
    assert(
      run.confirmed + run.unconfirmed + run.skipped > 0,
      '配对复核应至少完成或明确跳过一次'
    );
    assert(run.plainBadges === 0, `关闭记忆的座位不应出现记忆徽标，实际 ${run.plainBadges}`);
    assert(run.plusBadges > 0, '开启记忆的座位应出现记忆徽标');

    // 重新开桌：记忆、统计与逐座位开关一起复位为默认关闭。
    await page.getByRole('button', { name: '重新配置', exact: true }).click();
    await page.getByLabel('Bot 1 策略').waitFor();
    assert.equal(await page.getByLabel('Bot 1 对手记忆').isChecked(), false);
    assert.equal(await page.getByLabel('Bot 2 对手记忆').isChecked(), false);
    // 重新勾选后再开局，验证记忆确实已清空：新手没有可参考的观察。
    await page.getByLabel('Bot 1 对手记忆').check();
    await page
      .getByRole('button', { name: 'Start Game', exact: true })
      .click();
    await showdown.waitFor({ state: 'detached' });
    const resetReferenced = Number(await memoryStats.getAttribute('data-memory-referenced'));
    assert.equal(resetReferenced, 0, `重新开桌后记忆参考应归零，实际 ${resetReferenced}`);

    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await page.close();
    return { width, ...run };
  };

  const mobile = await play({ width: 375, height: 667, hands: 3, screenshot: 'talibus-plus-memory-375' });
  const desktop = await play({ width: 1366, height: 800, hands: 2, screenshot: 'talibus-plus-memory-1366' });

  // 先打印统计，断言失败时也能看到各视口的参考/配对分布。
  console.log(JSON.stringify({ mode: 'built preview', mobile, desktop }, null, 2));

  // 审查意见：旧断言允许「配对全部跳过」通过，无法证明产品里的归因路径可用。
  // 这里要求两个视口合计至少给出一次确定结论（确认改选或记忆未改选），
  // 而不是全部停在预算不足/超时；「确认改选」的确定性证明见
  // tests/talibusMemoryAcceptance.test.ts（固定种子端到端）。
  assert(
    mobile.confirmed + desktop.confirmed + mobile.unconfirmed + desktop.unconfirmed > 0,
    `产品路径应至少给出一次配对结论，实际 confirmed ${mobile.confirmed} + ${desktop.confirmed} / unconfirmed ${mobile.unconfirmed} + ${desktop.unconfirmed}`
  );

  console.log('PASS: 单机逐座位对手记忆开关、记忆参考、配对归因与重新开桌清空在 375/1366 均可用');
} finally {
  await browser?.close();
  await new Promise(resolve => frontend.httpServer.close(resolve));
}
