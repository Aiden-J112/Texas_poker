import assert from 'node:assert/strict';
import { chromium, errors as playwrightErrors } from 'playwright';

// `npm run check` 里本回归紧接前后端构建之后运行，机器负载高于单独执行时。
// 单次按钮等待给足余量，避免把「构建后的短暂卡顿」误报成流程失败（与 check-responsive 的 60 秒导航上限同口径）。
const ACTION_TIMEOUT_MS = Number(process.env.REVIEW_ACTION_TIMEOUT_MS) || 20_000;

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
}

export async function checkReviewScenario({ scenario, urls, output, results, errors }) {
  const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });
  try {
    for (const mode of ['solo', 'online']) {
      const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
      const name = `${mode}-375x667-${scenario}`;
      const states = [], sent = [];
      page.on('pageerror', error => errors.push(String(error)));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      page.on('websocket', socket => {
        socket.on('framesent', ({ payload }) => sent.push(JSON.parse(String(payload))));
        socket.on('framereceived', ({ payload }) => {
          const message = JSON.parse(String(payload));
          if (message.type === 'game_state') states.push(message.state);
        });
      });
      const random = Math.random;
      try {
        await page.goto(urls[mode]);
        if (mode === 'online') {
          await page.getByText('状态：在线', { exact: true }).waitFor();
          await page.getByPlaceholder('输入昵称').fill('You');
          await page.getByRole('button', { name: '创建房间', exact: true }).click();
        }
        const seats = scenario === 'short-blind-call' ? 2 : 3;
        await page.getByLabel('Seats', { exact: true }).selectOption(String(seats));
        await page.getByLabel('Bots', { exact: true }).selectOption(String(seats - 1));
        await page.getByLabel('全部设为', { exact: true }).selectOption('low');
        const startHand = async name => {
          // Fix deck shuffling only. Animation ids need distinct random values
          // while a hand runs, otherwise this fixture creates duplicate keys.
          Math.random = () => 0.999999;
          await page.evaluate(() => { Math.random = () => 0.999999; });
          await page.getByRole('button', { name, exact: true }).click();
          Math.random = random;
          await page.evaluate(() => {
            let seed = 20261107;
            Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
          });
        };
        await startHand('Start Game');
        const settlement = page.getByRole('region', { name: '本手结算', exact: true });
        const formedPots = page.getByRole('list', { name: '已形成底池' });
        const finishHand = async () => {
          const action = page.getByRole('button', { name: /^(Check|Call \d+( \(All-in\))?)$/, exact: true, disabled: false });
          for (let step = 0; step < 12; step++) {
            const deadline = performance.now() + ACTION_TIMEOUT_MS;
            for (let remaining = ACTION_TIMEOUT_MS; remaining > 0; remaining = deadline - performance.now()) {
              await action.or(settlement).first().waitFor({ timeout: remaining });
              if (await settlement.isVisible()) return;
              try {
                // The action can disappear during the click. Check for settlement again
                // before the automatic deal can make a same-named action available.
                await action.click({ timeout: Math.min(500, remaining) });
                break;
              } catch (error) {
                if (!(error instanceof playwrightErrors.TimeoutError) || performance.now() >= deadline) throw error;
              }
            }
          }
          throw new Error('Timed out completing browser hand');
        };
        if (scenario === 'short-blind-call') {
          const call = page.getByRole('button', { name: 'Call 2', exact: true });
          await call.waitFor(); await reachable(call);
          assert.equal(await formedPots.count(), 0, 'short-blind all-in has no side pot');
          assert.equal(await page.getByRole('button', { name: /^(Raise|Bet|All In)$/ }).count(), 0);
          await page.screenshot({ path: `${output}/${name}-action.png` });
          await call.click();
          await page.getByRole('group', { name: /^You，筹码 93/ }).waitFor();
          await settlement.waitFor();
          assert.match(await settlement.innerText(), /Pot:\s*\$14/);
          assert.equal(await settlement.getByText(/未跟注返还/).count(), 0);
          if (mode === 'online') {
            assert(sent.some(message => message.type === 'player_action' && message.action === 'call'));
            assert(states.some(state => state.pot === 14 && state.players[0].chips === 93), 'real authority deducts exactly 2');
            assert.deepEqual(states.at(-1).showdownSummary.pots.map(pot => pot.amount), [14]);
          }
          results.push({ name, displayedCall: 2, deducted: 2, contestedPot: 14, returned: 0 });
        } else {
          await finishHand();
          await startHand('下一手');
          await settlement.waitFor({ state: 'detached' });
          const slider = page.getByRole('slider');
          await slider.focus(); await slider.press('Home');
          for (let step = 0; step < 8; step++) await slider.press('ArrowRight');
          assert.equal(await slider.getAttribute('aria-valuenow'), '90');
          await page.getByRole('button', { name: 'Raise', exact: true }).click();
          const call = page.getByRole('button', { name: 'Call 50', exact: true });
          await call.waitFor();
          assert.equal(await formedPots.count(), 0, 'a funded player still owing 50 does not create a side pot');
          await call.click();
          const bet = page.getByRole('button', { name: 'Bet', exact: true });
          await bet.waitFor();
          assert.equal(await formedPots.count(), 0, 'a fully matched main pot is still shown as a total');
          await slider.focus(); await slider.press('Home');
          for (let step = 0; step < 9; step++) await slider.press('ArrowRight');
          assert.equal(await slider.getAttribute('aria-valuenow'), '100');
          await bet.click();
          await formedPots.getByText('Main Pot: $450', { exact: true }).waitFor({ timeout: 3000 });
          assert.match(await page.getByText('Pot:', { exact: true }).locator('..').innerText(), /^Pot:\s*\$650$/);
          await reachable(formedPots.getByText('Side Pot 1: $200', { exact: true }));
          assert.equal(await settlement.count(), 0, 'side pot is visible before settlement');
          const handNumber = states.at(-1)?.handNumber;
          await page.screenshot({ path: `${output}/${name}-live-pots.png` });
          await finishHand();
          assert.equal(await formedPots.count(), 0, 'the live list gives way to the settlement');
          const payouts = await settlement.getByText(/^\+\$\d+$/).allTextContents();
          const paid = payouts.reduce((sum, payout) => sum + Number(payout.slice(2)), 0);
          assert.equal(paid, 650, name);
          if (mode === 'online') {
            const authority = states.at(-1);
            assert.equal(authority.handNumber, handNumber, 'settlement belongs to the hand that formed the side pot');
            const summary = authority.showdownSummary;
            assert.equal(summary.payouts.reduce((sum, payout) => sum + payout.amount, 0), 650);
            assert.equal(summary.allInPlayerIds.length, 1, 'one all-in player, other two continue betting');
            assert.deepEqual(summary.pots.map(pot => pot.amount), [450, 200]);
            assert.deepEqual(summary.pots.map(pot => pot.eligiblePlayerIds.length), [3, 2]);
            assert.equal(summary.pots.some(pot => pot.isUncalled), false);
          }
          for (const label of [/^Main Pot: \$450 -> /, /^Side Pot 1: \$200 -> /]) {
            const detail = settlement.getByText(label);
            await detail.waitFor({ timeout: 3000 });
            await reachable(detail);
            assert.match(await detail.innerText(), /-> .+/, 'each pot exposes its recipient');
          }
          assert.equal(await settlement.getByText(/未跟注返还/).count(), 0, 'contested side pot is not an uncalled return');
          results.push({ name, allInPlayers: 1, livePots: [450, 200], settledPots: [450, 200], eligiblePlayers: [3, 2], paid: 650, returned: 0 });
        }
        await page.screenshot({ path: `${output}/${name}-settlement.png` });
        console.log(`PASS ${name}: real controls, balances and accessible settlement details`);
      } finally { Math.random = random; await page.close(); }
    }
    assert.deepEqual(errors, [], 'review browser scenarios have no console/runtime errors');
  } finally { await browser.close(); }
}
