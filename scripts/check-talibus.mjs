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
        const panel = page.getByTestId('suggestion-panel');
        await panel.waitFor();
        assert.equal(await panel.getAttribute('data-source'), 'talibus');
        await page.waitForFunction(
          () => document.querySelector('[data-testid="suggestion-status"]')?.getAttribute('data-status') === 'ready',
          undefined,
          { timeout: 10000 }
        );
        assert.equal(await page.getByTestId('suggestion-source').innerText(), '来源：Talibus');
        await page.getByTestId('suggestion-distribution').waitFor();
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

  const modelRoute = '**/talibus/strategy_shared_best_ring.onnx';
  const loadingPage = await browser.newPage({ viewport: { width: 375, height: 667 } });
  let releaseModel;
  const modelGate = new Promise(resolve => { releaseModel = resolve; });
  await loadingPage.route(modelRoute, async route => {
    await modelGate;
    await route.continue();
  });
  await loadingPage.goto(base);
  await loadingPage.getByLabel('Seats', { exact: true }).selectOption('2');
  await loadingPage.getByLabel('Bot 策略', { exact: true }).selectOption('talibus');
  await loadingPage.getByRole('button', { name: 'Start Game', exact: true }).click();
  await loadingPage.getByText('AI 建议', { exact: true }).click();
  const loadingPanel = loadingPage.getByTestId('suggestion-panel');
  await loadingPanel.waitFor();
  assert.equal(await loadingPanel.getAttribute('data-source'), 'talibus');
  const loadingStatus = loadingPage.getByTestId('suggestion-status');
  await loadingStatus.waitFor();
  assert.equal(await loadingStatus.getAttribute('data-status'), 'loading');
  releaseModel();
  await loadingPage.waitForFunction(
    () => document.querySelector('[data-testid="suggestion-status"]')?.getAttribute('data-status') === 'ready',
    undefined,
    { timeout: 15000 }
  );
  await loadingPage.getByTestId('suggestion-distribution').waitFor();
  console.log('PASS: Talibus suggestion shows loading while the model request is held, then renders its distribution');
  await loadingPage.close();

  const missingModel = await browser.newPage({ viewport: { width: 375, height: 667 } });
  await missingModel.route(modelRoute, route => route.fulfill({ status: 404, body: 'model unavailable' }));
  await missingModel.goto(base);
  await missingModel.getByLabel('Seats', { exact: true }).selectOption('2');
  await missingModel.getByLabel('Bot 策略', { exact: true }).selectOption('talibus');
  await missingModel.getByRole('button', { name: 'Start Game', exact: true }).click();
  await missingModel.getByText('AI 建议', { exact: true }).click();
  const fallbackSuggestion = missingModel.getByTestId('suggestion-panel');
  await fallbackSuggestion.waitFor();
  assert.equal(await fallbackSuggestion.getAttribute('data-source'), 'talibus');
  await missingModel.waitForFunction(
    () => document.querySelector('[data-testid="suggestion-status"]')?.getAttribute('data-status') === 'fallback',
    undefined,
    { timeout: 10000 }
  );
  const fallbackText = await missingModel.getByTestId('suggestion-status').innerText();
  assert(fallbackText.includes('Jax 回退'), 'fallback status names the Jax fallback');
  assert(fallbackText.includes('模型不可用'), 'fallback status keeps the reason');
  await missingModel.getByText('AI 建议', { exact: true }).click();
  console.log('PASS: Talibus suggestion keeps the Jax fallback reason when the local model is missing');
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
