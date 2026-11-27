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

  const playSoloTable = async ({ width, height, hands, screenshot }) => {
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

    const strategyOptions = await page.getByLabel('Bot 1 策略').locator('option').allInnerTexts();
    assert.deepEqual(strategyOptions, ['Low', 'Medium', 'High', 'Xhigh', 'Max']);
    // 新桌默认 Xhigh，后续手动切到 High 做对照。
    assert.equal(await page.getByLabel('Bot 1 策略').inputValue(), 'xhigh');
    assert.equal(await page.getByLabel('Bot 2 策略').inputValue(), 'xhigh');

    const showdown = page.getByRole('region', { name: '本手结算', exact: true });
    const humanAction = page.getByRole('button', {
      name: /^(Check|Call \d+( \(All-in\))?)$/,
      disabled: false
    });
    const stats = page.getByTestId('talibus-stats');
    const searchStats = page.getByTestId('talibus-search-stats');
    const searchSeats = page.getByRole('group', { name: /档位 Xhigh/ });
    const plainSeats = page.getByRole('group', { name: /档位 High(，|$)/ });
    const badge = page.getByTestId('hand-decision-search-badge');

    const startHand = async (firstHand) => {
      await page.getByRole('button', { name: firstHand ? 'Start Game' : '下一手', exact: true }).click();
      await showdown.waitFor({ state: 'detached' });
    };

    const finishHand = async () => {
      for (let step = 0; step < 24; step++) {
        await humanAction.or(showdown).first().waitFor({ timeout: 20000 });
        if (await showdown.isVisible()) break;
        await humanAction.click();
      }
      await showdown.waitFor({ timeout: 30000 });
    };

    const playToShowdown = async (firstHand) => {
      await startHand(firstHand);
      await finishHand();
    };

    const openDrawer = async () => {
      await page.getByTestId('god-view-toggle').click();
      await page.getByTestId('hand-decisions-open').click();
      const drawer = page.getByTestId('hand-decisions-drawer');
      await drawer.waitFor();
      return drawer;
    };

    const assertNoOverflow = async (drawer) => {
      const drawerOverflow = await drawer.evaluate(element => element.scrollWidth - element.clientWidth);
      assert(drawerOverflow <= 1, `drawer overflows by ${drawerOverflow}px at ${width}px`);
      const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(pageOverflow <= 1, `page overflows by ${pageOverflow}px at ${width}px`);
    };

    const closeDrawer = async (drawer) => {
      await drawer.getByRole('button', { name: '关闭', exact: true }).first().click();
      await page.getByTestId('god-view-toggle').click();
    };

    // 第一段：明确选 High，同桌不应出现搜索痕迹。
    await page.getByLabel('全部设为', { exact: true }).selectOption('high');
    await playToShowdown(true);
    assert.equal(await searchSeats.count(), 0);
    assert.equal(await plainSeats.count(), 2);
    await stats.getByText(/模型决策/).waitFor();
    assert.equal(await searchStats.count(), 0);
    {
      const drawer = await openDrawer();
      const cards = page.getByTestId('hand-decision-card');
      assert((await cards.count()) > 0);
      assert.equal(await badge.count(), 0);
      await cards.first().locator('summary').click();
      assert.equal(await page.getByTestId('hand-decision-search-facts').count(), 0);
      const text = await cards.first().innerText();
      assert(text.includes('High'), '复盘里应显示新档位名 High');
      assert(!text.includes('Talibus'), '复盘里不应再出现旧模型名 Talibus');
      await assertNoOverflow(drawer);
      await page.screenshot({ path: `${output}/${screenshot}-plain-high.png` });
      await closeDrawer(drawer);
    }

    // 第二段：重新配置回大厅，把 Bot 1 改为 Xhigh，Bot 2 保持 High。
    await page.getByRole('button', { name: '重新配置', exact: true }).click();
    await page.getByLabel('Bot 1 策略').waitFor();
    await page.getByLabel('Bot 1 策略').selectOption('xhigh');
    assert.equal(await page.getByLabel('Bot 2 策略').inputValue(), 'high');
    const run = {
      hands: 0,
      attempts: 0,
      changed: 0,
      kept: 0,
      incomplete: 0,
      modelFallback: 0,
      badges: {},
      searchCards: 0,
      plainCards: 0
    };

    for (let hand = 0; hand < hands; hand++) {
      if (hand === 0) {
        // 两档同桌但轮到真人时，AI 建议仍必须按 Xhigh 计算（带搜索）。
        await startHand(true);
        await humanAction.first().waitFor({ timeout: 30000 });
        await page.getByText('AI 建议', { exact: true }).click();
        const panel = page.getByTestId('suggestion-panel');
        await panel.waitFor();
        assert.equal(await panel.getAttribute('data-source'), 'model');
        await page.waitForFunction(
          () => document.querySelector('[data-testid="suggestion-status"]')?.getAttribute('data-status') === 'ready',
          undefined,
          { timeout: 30000 }
        );
        assert.equal(await page.getByTestId('suggestion-source').innerText(), '策略档位：Xhigh');
        await page.getByTestId('suggestion-search-note').waitFor();
        await page.getByText('AI 建议', { exact: true }).click();
        await finishHand();
      } else {
        await playToShowdown(false);
      }

      assert.equal(await searchSeats.count(), 1);
      assert.equal(await plainSeats.count(), 1);
      await stats.getByText(/模型决策/).waitFor();
      await searchStats.waitFor();
      assert.match(await searchStats.innerText(), /^搜索 \d+ · 改选 \d+ · 沿用 \d+ · 未完成 \d+ · 回退 \d+$/);
      run.hands += 1;
      run.attempts = Number(await searchStats.getAttribute('data-search-attempts'));
      run.changed = Number(await searchStats.getAttribute('data-search-changed'));
      run.kept = Number(await searchStats.getAttribute('data-search-kept'));
      run.incomplete = Number(await searchStats.getAttribute('data-search-incomplete'));
      run.modelFallback = Number(await searchStats.getAttribute('data-model-fallback'));

      const drawer = await openDrawer();
      const searchCards = page.getByTestId('hand-decision-card').filter({ hasText: 'Bot 1' });
      const plainCards = page.getByTestId('hand-decision-card').filter({ hasText: 'Bot 2' });
      run.searchCards += await searchCards.count();
      run.plainCards += await plainCards.count();
      assert((await searchCards.count()) > 0);
      assert((await plainCards.count()) > 0);
      // Xhigh 每次决策都带搜索徽标；High 一次都不带。
      assert.equal(await searchCards.getByTestId('hand-decision-search-badge').count(), await searchCards.count());
      assert.equal(await plainCards.getByTestId('hand-decision-search-badge').count(), 0);
      for (const tone of ['changed', 'kept', 'incomplete', 'model-fallback']) {
        run.badges[tone] = (run.badges[tone] ?? 0) + await page.locator(`[data-search-tone="${tone}"]`).count();
      }
      await searchCards.first().locator('summary').click();
      const searchFacts = searchCards.first().getByTestId('hand-decision-search-facts');
      await searchFacts.waitFor();
      assert((await searchFacts.innerText()).includes('原动作'));
      const searchText = await searchCards.first().innerText();
      assert(searchText.includes('Xhigh'), '复盘里应显示新档位名 Xhigh');
      assert(!searchText.includes('Talibus+'), '复盘里不应再出现旧名 Talibus+');
      await plainCards.first().locator('summary').click();
      assert.equal(await plainCards.first().getByTestId('hand-decision-search-facts').count(), 0);
      const plainText = await plainCards.first().innerText();
      assert(plainText.includes('High'));
      assert(!plainText.includes('Talibus'));
      await assertNoOverflow(drawer);
      await page.screenshot({ path: `${output}/${screenshot}-mixed-hand-${hand + 1}.png` });
      await closeDrawer(drawer);
    }

    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    assert(run.attempts > 0, 'Xhigh search ran');
    assert(run.kept + run.changed > 0, 'at least one search finished');
    if (run.changed === 0) {
      assert(run.kept > 0, 'no changed decisions in 3 hands, but kept decisions prove the search completed');
    }
    assert(run.badges.changed + run.badges.kept > 0);
    await page.close();
    return { width, ...run, screenshot: `${output}/${screenshot}-mixed-hand-${hands}.png` };
  };

  const mobile = await playSoloTable({ width: 375, height: 667, hands: 3, screenshot: 'talibus-plus-solo-375' });
  const desktop = await playSoloTable({ width: 1366, height: 800, hands: 1, screenshot: 'talibus-plus-solo-1366' });

  console.log(JSON.stringify({
    mode: 'built preview',
    browser: browser.version(),
    mobile,
    desktop
  }, null, 2));
  console.log('PASS: 单机五档、Xhigh 建议提示、搜索统计与决策记录在 375/1366 均可用');
} finally {
  await browser?.close();
  await new Promise(resolve => frontend.httpServer.close(resolve));
}
