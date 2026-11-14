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
    assert.deepEqual(strategyOptions, ['简单', 'Jax', 'Talibus', 'Talibus+']);
    await page.getByLabel('全部设为', { exact: true }).selectOption('talibus-plus');

    const showdown = page.getByRole('region', { name: '本手结算', exact: true });
    const humanAction = page.getByRole('button', {
      name: /^(Check|Call \d+( \(All-in\))?)$/,
      disabled: false
    });
    const stats = page.getByTestId('talibus-stats');
    const searchStats = page.getByTestId('talibus-search-stats');
    const run = { hands: 0, attempts: 0, changed: 0, kept: 0, incomplete: 0, modelFallback: 0, badges: {}, searchCards: 0 };

    for (let hand = 0; hand < hands; hand++) {
      await page.getByRole('button', { name: hand === 0 ? 'Start Game' : '下一手', exact: true }).click();
      await showdown.waitFor({ state: 'detached' });

      if (hand === 0) {
        await page.getByText('AI 建议', { exact: true }).click();
        const panel = page.getByTestId('suggestion-panel');
        await panel.waitFor();
        assert.equal(await panel.getAttribute('data-source'), 'talibus');
        await page.waitForFunction(
          () => document.querySelector('[data-testid="suggestion-status"]')?.getAttribute('data-status') === 'ready',
          undefined,
          { timeout: 15000 }
        );
        assert.equal(await page.getByTestId('suggestion-source').innerText(), '来源：Talibus');
        assert.equal(
          (await page.getByTestId('suggestion-plus-notice').innerText()).trim(),
          '建议使用普通 Talibus（不启用 Talibus+ 搜索）'
        );
        await page.getByText('AI 建议', { exact: true }).click();
      }

      for (let step = 0; step < 24; step++) {
        await humanAction.or(showdown).first().waitFor({ timeout: 20000 });
        if (await showdown.isVisible()) break;
        await humanAction.click();
      }
      await showdown.waitFor({ timeout: 30000 });

      const talibusPlusSeats = page.getByRole('group', { name: /档位 Talibus\+/ });
      assert.equal(await talibusPlusSeats.count(), 2);
      await stats.getByText(/Talibus 模型/).waitFor();
      await searchStats.waitFor();
      assert.match(await searchStats.innerText(), /^搜索 \d+ · 改选 \d+ · 沿用 \d+ · 未完成 \d+ · 回退 \d+$/);
      run.hands += 1;
      run.attempts = Number(await searchStats.getAttribute('data-search-attempts'));
      run.changed = Number(await searchStats.getAttribute('data-search-changed'));
      run.kept = Number(await searchStats.getAttribute('data-search-kept'));
      run.incomplete = Number(await searchStats.getAttribute('data-search-incomplete'));
      run.modelFallback = Number(await searchStats.getAttribute('data-model-fallback'));

      await page.getByTestId('god-view-toggle').click();
      await page.getByTestId('hand-decisions-open').click();
      const drawer = page.getByTestId('hand-decisions-drawer');
      await drawer.waitFor();
      const cards = page.getByTestId('hand-decision-card');
      assert((await cards.count()) > 0);
      const badges = page.getByTestId('hand-decision-search-badge');
      assert.equal(await badges.count(), await cards.count());
      for (const tone of ['changed', 'kept', 'incomplete', 'model-fallback']) {
        run.badges[tone] = (run.badges[tone] ?? 0) + await page.locator(`[data-search-tone="${tone}"]`).count();
      }
      await cards.first().locator('summary').click();
      run.searchCards += await page.getByTestId('hand-decision-search-facts').count();
      assert((await page.getByTestId('hand-decision-search-facts').first().innerText()).includes('原动作'));
      const drawerOverflow = await drawer.evaluate(element => element.scrollWidth - element.clientWidth);
      assert(drawerOverflow <= 1, `drawer overflows by ${drawerOverflow}px at ${width}px`);
      const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(pageOverflow <= 1, `page overflows by ${pageOverflow}px at ${width}px`);
      await page.screenshot({ path: `${output}/${screenshot}-hand-${hand + 1}.png` });
      await drawer.getByRole('button', { name: '关闭', exact: true }).first().click();
      await page.getByTestId('god-view-toggle').click();
    }

    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    assert(run.attempts > 0, 'Talibus+ search ran');
    assert(run.kept + run.changed > 0, 'at least one search finished');
    if (run.changed === 0) {
      assert(run.kept > 0, 'no changed decisions in 3 hands, but kept decisions prove the search completed');
    }
    assert(run.badges.changed + run.badges.kept > 0);
    await page.close();
    return { width, ...run, screenshot: `${output}/${screenshot}-hand-${hands}.png` };
  };

  const mobile = await playSoloTable({ width: 375, height: 667, hands: 3, screenshot: 'talibus-plus-solo-375' });
  const desktop = await playSoloTable({ width: 1366, height: 800, hands: 1, screenshot: 'talibus-plus-solo-1366' });

  console.log(JSON.stringify({
    mode: 'built preview',
    browser: browser.version(),
    mobile,
    desktop
  }, null, 2));
  console.log('PASS: 单机 Talibus+ 档位、建议提示、搜索统计与决策记录在 375/1366 均可用');
} finally {
  await browser?.close();
  await new Promise(resolve => frontend.httpServer.close(resolve));
}
