import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer, preview } from 'vite';

const frontend = process.argv.includes('--dev')
  ? await createServer({ mode: 'solo', server: { host: '127.0.0.1', port: 0 } })
  : await preview({ mode: 'solo', preview: { host: '127.0.0.1', port: 0 } });
if ('listen' in frontend) await frontend.listen();
const base = frontend.resolvedUrls?.local[0];
assert(base);
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });
  const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
  const errors = [];
  const external = [];
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(base).origin) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', event => { if (event.type() === 'error') errors.push(event.text()); });
  await page.addInitScript(() => {
    let seed = 42;
    Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
    window.talibusTimings = [];
    let count = 0;
    new MutationObserver(() => {
      const stats = document.querySelector('[data-testid="talibus-stats"]')?.dataset;
      if (!stats) return;
      const next = Number(stats.modelCount) + Number(stats.fallbackCount);
      if (next > count) {
        window.talibusTimings.push({
          model: Number(stats.modelCount),
          fallback: Number(stats.fallbackCount),
          ms: Number(stats.decisionMs),
          reason: stats.fallbackReason
        });
        count = next;
      }
    }).observe(document, { subtree: true, attributes: true, childList: true });
  });
  await page.goto(base);
  const soloTab = page.getByRole('button', { name: /单机/ });
  if (await soloTab.isVisible()) await soloTab.click();
  await page.getByLabel('Seats', { exact: true }).selectOption('6');
  await page.getByLabel('Bots', { exact: true }).selectOption('5');
  await page.getByLabel('Bot 策略', { exact: true }).selectOption('talibus');
  const showdown = page.getByRole('region', { name: '本手结算', exact: true });
  const humanAction = page.getByRole('button', {
    name: /^(Check|Call \d+( \(All-in\))?)$/,
    disabled: false
  });
  const stats = page.getByTestId('talibus-stats');
  const initialMetrics = await page.context().newCDPSession(page);
  await initialMetrics.send('Performance.enable');
  const jsHeap = async () => (await initialMetrics.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'JSHeapUsedSize')?.value;
  const heapBefore = await jsHeap();
  let suggestionChecked = false;
  for (let hand = 0; hand < 3; hand++) {
    await page.getByRole('button', { name: hand === 0 ? 'Start Game' : '下一手', exact: true }).click();
    await showdown.waitFor({ state: 'detached' });
    for (let step = 0; step < 20; step++) {
      await humanAction.or(showdown).first().waitFor({ timeout: 10000 });
      if (await showdown.isVisible()) break;
      if (!suggestionChecked) {
        await page.getByText('AI 建议', { exact: true }).click();
        await page.getByText('策略档位：Jax', { exact: true }).waitFor();
        await page.getByText('AI 建议', { exact: true }).click();
        suggestionChecked = true;
      }
      await humanAction.click();
    }
    await showdown.waitFor({ timeout: 10000 });
    assert(Number(await stats.getAttribute('data-model-count')) > 0, await stats.innerText());
  }
  assert(suggestionChecked);
  const model = Number(await stats.getAttribute('data-model-count'));
  const fallback = Number(await stats.getAttribute('data-fallback-count'));
  const timings = await page.evaluate(() => window.talibusTimings);
  const warm = timings.slice(1).map(decision => decision.ms).sort((a, b) => a - b);
  const quantile = fraction => warm[Math.ceil(warm.length * fraction) - 1];
  const memory = await jsHeap();
  const summary = {
    mode: process.argv.includes('--dev') ? 'Vite dev' : 'built preview',
    browser: browser.version(),
    hands: 3, seats: 6, bots: 5, model, fallback,
    fallbackRate: fallback / (model + fallback),
    fallbackReasons: [...new Set(timings.flatMap(item => item.reason ?? []))],
    coldFirstDecisionMs: timings[0]?.ms,
    timedWarmDecisions: warm.length, warmP50Ms: quantile(0.5), warmP95Ms: quantile(0.95),
    pageJsHeapBeforeBytes: heapBefore, pageJsHeapAfterBytes: memory,
    external, errors
  };
  console.log(JSON.stringify(summary, null, 2));
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  const output = 'output/playwright';
  await mkdir(output, { recursive: true });
  const suffix = process.argv.includes('--dev') ? 'dev' : 'preview';
  await page.screenshot({ path: `${output}/talibus-6max-${suffix}.png` });

  const missingModel = await browser.newPage({ viewport: { width: 375, height: 667 } });
  const modelRoute = '**/talibus/strategy_shared_best_ring.onnx';
  await missingModel.route(modelRoute, route => route.fulfill({ status: 404, body: 'model unavailable' }));
  await missingModel.goto(base);
  await missingModel.getByLabel('Seats', { exact: true }).selectOption('2');
  await missingModel.getByLabel('Bot 策略', { exact: true }).selectOption('talibus');
  await missingModel.getByRole('button', { name: 'Start Game', exact: true }).click();
  await missingModel.getByRole('button', { name: /^Call \d+$/, disabled: false }).click();
  const fallbackStatus = missingModel.getByTestId('talibus-stats');
  await fallbackStatus.getByText(/模型不可用/).waitFor();
  assert.equal(await fallbackStatus.getAttribute('data-model-count'), '0');
  assert.equal(await fallbackStatus.getAttribute('data-fallback-reason'), 'model-unavailable');
  assert(Number(await fallbackStatus.getAttribute('data-fallback-count')) > 0);
  console.log('PASS: model HTTP 404 falls back to Jax through the solo UI');
  await missingModel.unroute(modelRoute);
  const recovered = missingModel.getByTestId('talibus-stats').filter({ hasText: /Talibus 模型 [1-9]/ });
  const nextAction = missingModel.getByRole('button', {
    name: /^(Check|Call \d+( \(All-in\))?|下一手)$/,
    disabled: false
  });
  for (let step = 0; step < 12 && !(await recovered.isVisible()); step++) {
    await recovered.or(nextAction).first().waitFor({ timeout: 10000 });
    if (!(await recovered.isVisible())) await nextAction.click();
  }
  assert(Number(await recovered.getAttribute('data-model-count')) > 0);
  console.log('PASS: the same solo table resumes model inference when the local file becomes available');
} finally {
  await browser?.close();
  if ('close' in frontend) await frontend.close();
  else await new Promise(resolve => frontend.httpServer.close(resolve));
}
