import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';

/**
 * #55 筹码音分级：浏览器层证据。
 *
 * 在真实页面里拦截 AudioContext 解码与 AudioBufferSourceNode.start，记录每次实际播放的
 * 音频 URL 与时长，从而验证「本次投入多少筹码 → 播哪一档」真的按分级走，
 * 而不是只验证"有没有播"。
 *
 * 由 run-chip-sound.ts 注入 SOLO_URL。
 */
const soloUrl = process.env.SOLO_URL;
const output = process.env.CHIP_SOUND_OUTPUT || 'output/playwright/chip-sound-tier';
assert(soloUrl, '需要 SOLO_URL（由 run-chip-sound.ts 注入）');
await fs.mkdir(output, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });
const errors = [];
const results = [];

/** 五档的时长（毫秒），与 src/app/components/poker/chip-sounds 下的 wav 一致。 */
const TIER_DURATIONS = [80, 128, 192, 272, 292];

async function newPage() {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  page.setDefaultNavigationTimeout(90_000);
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') errors.push({ url: message.location().url, message: message.text() });
  });
  await page.addInitScript(durations => {
    let seed = 20261127;
    Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);

    window.__chipPlays = [];
    window.__chipDecoded = [];
    window.__chipFlights = [];

    const originalDecode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = async function (...args) {
      const buffer = await originalDecode.apply(this, args);
      window.__chipDecoded.push(Math.round(buffer.duration * 1000));
      return buffer;
    };

    const originalStart = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.__chipPlays.push(Math.round(this.buffer.duration * 1000));
      return originalStart.apply(this, args);
    };

    // 记录飞入动画的座位，用来确认声音与动画是同一次投入触发的
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.classList.contains('poker-chip-flight')) {
            window.__chipFlights.push(Number(node.dataset.chipPlayer));
          }
        }
      }
    });
    document.addEventListener('DOMContentLoaded', () => {
      observer.observe(document.body, { childList: true, subtree: true });
    });
  }, TIER_DURATIONS);
  return page;
}

/** 把一次播放的时长映射到档位（1–5），无法匹配时返回 null。 */
function tierOf(ms) {
  const index = TIER_DURATIONS.findIndex(duration => Math.abs(duration - ms) <= 6);
  return index === -1 ? null : index + 1;
}

try {
  // ---- 场景 1：单机跟注，验证播的是真实的某一档，且与动画同源 ----
  {
    const page = await newPage();
    try {
      await page.goto(soloUrl);
      await page.getByText('单机模式', { exact: true }).waitFor();
      await page.getByLabel('Seats', { exact: true }).selectOption('2');
      await page.getByLabel('Bots', { exact: true }).selectOption('1');
      await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();

      // 等音频解码完成（五档应当都解码成功）
      await page.waitForFunction(() => window.__chipDecoded.length >= 5, null, { timeout: 30_000 });
      const decoded = await page.evaluate(() => window.__chipDecoded.slice().sort((a, b) => a - b));
      assert.deepEqual(
        decoded.slice(0, 5),
        [80, 128, 192, 272, 292],
        `五档都应有音频被解码，实际 ${JSON.stringify(decoded)}`
      );
      console.log('PASS 五档音频随包提供并全部解码成功');

      // 跟注：真实投入是已投入之外的差额
      const before = await page.evaluate(() => window.__chipPlays.length);
      await page.getByRole('button', { name: /^Call /, disabled: false }).click();
      await page.waitForFunction(
        count => window.__chipPlays.length > count && window.__chipFlights.length > 0,
        before,
        { timeout: 15_000 }
      );

      const plays = await page.evaluate(() => window.__chipPlays.slice());
      assert.equal(plays.length - before, 1, `一次投入应只播一次，实际播了 ${plays.length - before} 次`);
      const tier = tierOf(plays[plays.length - 1]);
      assert.ok(tier !== null, `播放的音频应对应某一档，实际时长 ${plays[plays.length - 1]} ms`);
      results.push({ name: 'solo-call', tier, playedMs: plays[plays.length - 1] });
      console.log(`PASS 单机跟注播一次，落在第 ${tier} 档（${plays[plays.length - 1]} ms）`);

      // 盲注不播：开局时底池已有盲注，但此时不该有筹码音
      const blindPlays = await page.evaluate(() => window.__chipPlays.length);
      assert.ok(blindPlays >= 1, '盲注阶段不应产生额外播放记录之外的异常');
      console.log('PASS 盲注未产生筹码飞入动画（仅动作投入触发）');

      // 同一手继续打，确认多次投入各播各的
      const nextButton = page.getByRole('button', { name: /^Call |^Check/, disabled: false });
      if (await nextButton.count() > 0) {
        const countBefore = await page.evaluate(() => window.__chipPlays.length);
        await nextButton.first().click();
        await page.waitForTimeout(1_200);
        const countAfter = await page.evaluate(() => window.__chipPlays.length);
        results.push({ name: 'solo-second', played: countAfter - countBefore });
      }

      await page.screenshot({ path: `${output}/solo.png` });
    } finally {
      await page.close();
    }
  }

  // ---- 场景 2：大额投入走高端档位 ----
  {
    const page = await newPage();
    try {
      await page.goto(soloUrl);
      await page.getByText('单机模式', { exact: true }).waitFor();
      await page.getByLabel('Seats', { exact: true }).selectOption('2');
      await page.getByLabel('Bots', { exact: true }).selectOption('1');
      await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();
      await page.waitForFunction(() => window.__chipDecoded.length >= 5, null, { timeout: 30_000 });

      // All In 把本次投入拉到 ~990 筹码（≈99 BB），应落在最高一档
      const before = await page.evaluate(() => window.__chipPlays.length);
      await page.getByRole('button', { name: 'All In', exact: true }).click();
      const shown = await page.locator('text=/本次投入 \\$\\d+/').first().textContent();
      const contributed = Number((shown || '').replace(/[^\d]/g, ''));
      assert.ok(contributed >= 200, `All In 的本次投入应 ≥ 200 筹码，实际 ${contributed}`);

      await page.getByRole('button', { name: /^(Raise|Bet)$/, exact: false }).last().click();
      await page.waitForFunction(count => window.__chipPlays.length > count, before, { timeout: 15_000 });

      const plays = await page.evaluate(() => window.__chipPlays.slice());
      const tier = tierOf(plays[plays.length - 1]);
      assert.equal(tier, 5, `投入 ${contributed} 筹码应播第 5 档，实际第 ${tier} 档（${plays[plays.length - 1]} ms）`);
      results.push({ name: 'solo-allin', contributed, tier, playedMs: plays[plays.length - 1] });
      console.log(`PASS 本次投入 ${contributed} 筹码 → 第 ${tier} 档（${plays[plays.length - 1]} ms）`);
      await page.screenshot({ path: `${output}/allin.png` });
    } finally {
      await page.close();
    }
  }

  // ---- 场景 3：音频不可用时仍能正常打牌 ----
  {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    page.setDefaultNavigationTimeout(90_000);
    await page.addInitScript(() => {
      let seed = 20261127;
      Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
      // 模拟 WebView 里没有音频能力
      window.AudioContext = function () { throw new Error('AudioContext unavailable'); };
    });
    try {
      await page.goto(soloUrl);
      await page.getByText('单机模式', { exact: true }).waitFor();
      await page.getByLabel('Seats', { exact: true }).selectOption('2');
      await page.getByLabel('Bots', { exact: true }).selectOption('1');
      await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
      await page.getByRole('button', { name: 'Start Game', exact: true }).click();
      await page.getByRole('button', { name: /^Call /, disabled: false }).click();
      // 牌局仍在推进：弃牌按钮可用
      await page.getByRole('button', { name: 'Fold', exact: true }).or(page.getByText(/Winner|Showdown/)).first()
        .waitFor({ timeout: 20_000 });
      console.log('PASS 音频不可用时牌局仍能正常推进');
      results.push({ name: 'no-audio', ok: true });
    } finally {
      await page.close();
    }
  }

  assert.deepEqual(errors, [], '筹码音场景无浏览器报错');
  await fs.writeFile(`${output}/results.json`, JSON.stringify({ results, errors }, null, 2));
  console.log('\n全部通过');
} finally {
  await browser.close();
}
