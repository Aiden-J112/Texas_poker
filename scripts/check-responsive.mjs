import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import WebSocket from 'ws';

// Public seam: real setup/buttons, real WebSocket opponents, browser geometry.
// No React state, CSS class assertions, synthetic clicks or production debug API.
const soloUrl = process.env.SOLO_URL || 'http://127.0.0.1:5175';
const onlineUrl = process.env.ONLINE_URL || 'http://127.0.0.1:5176';
const wsUrl = process.env.WS_URL || 'ws://127.0.0.1:3005/ws';
const output = process.env.RESPONSIVE_OUTPUT || 'output/playwright/responsive';
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });
const results = [], errors = [], staticWarnings = [];

async function reachable(locator, touch = false) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.evaluate(element => {
    const r = element.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { x: r.x, y: r.y, width: r.width, height: r.height,
      vw: innerWidth, vh: innerHeight, hit: hit === element || element.contains(hit) };
  });
  assert(box.x >= -1 && box.y >= -1 && box.x + box.width <= box.vw + 1 && box.y + box.height <= box.vh + 1,
    `Viewport bounds: ${await locator.innerText()} ${JSON.stringify(box)}`);
  assert(box.hit, `Pointer hit: ${await locator.innerText()} ${JSON.stringify(box)}`);
  if (touch) assert(box.width >= 44 && box.height >= 44, `44px target: ${JSON.stringify(box)}`);
}
async function newPage(viewport) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const url = message.location().url;
    // The app has no favicon. Record that known static 404 separately from
    // runtime failures; do not suppress any other console error or request.
    if (url.endsWith('/favicon.ico') && message.text().includes('404')) staticWarnings.push({ url, message: message.text() });
    else errors.push({ url, message: message.text() });
  });
  await page.addInitScript(() => {
    let seed = 20261106;
    Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  });
  return page;
}
async function soloSetup(page, seats) {
  await page.goto(soloUrl);
  await page.getByLabel('Seats', { exact: true }).selectOption(String(seats));
  await page.getByLabel('Bots', { exact: true }).selectOption(String(seats - 1));
  for (const name of ['Seats', 'Bots', 'Bot 策略']) await reachable(page.getByLabel(name, { exact: true }), true);
  const start = page.getByRole('button', { name: 'Start Game', exact: true });
  await reachable(start, true); await start.click();
  return { cleanup: async () => {}, sent: [], states: [] };
}
async function onlineSetup(page, seats) {
  const states = [], sent = [], sockets = [], players = new Map();
  let hostId, roomCode, autoFold = false;
  page.on('websocket', socket => {
    socket.on('framereceived', ({ payload }) => {
      const message = JSON.parse(String(payload));
      if (message.type === 'room_joined') { hostId = message.playerId; roomCode = message.code; }
      if (message.type === 'game_state') {
        states.push(message.state);
        const current = message.state.currentPlayerId;
        if (autoFold && current !== hostId && players.has(current)) players.get(current).send(JSON.stringify({ type: 'player_action', action: 'fold' }));
      }
    });
    socket.on('framesent', ({ payload }) => sent.push(JSON.parse(String(payload))));
  });
  await page.goto(onlineUrl);
  await page.getByText('状态：在线', { exact: true }).waitFor();
  await page.getByPlaceholder('输入昵称').fill('长名称玩家甲乙丙丁戊己庚辛壬癸测试');
  for (const name of ['创建房间', '加入房间']) await reachable(page.getByRole('button', { name, exact: true }), true);
  await page.getByRole('button', { name: '创建房间', exact: true }).click();
  await page.getByLabel('Seats', { exact: true }).selectOption(String(seats));
  await page.getByLabel('Bots', { exact: true }).selectOption('0');
  await reachable(page.getByRole('button', { name: '复制房间号' }), true);
  for (let index = 1; index < seats; index++) {
    const ws = new WebSocket(wsUrl); sockets.push(ws);
    await new Promise(resolve => ws.once('open', resolve));
    const joined = new Promise(resolve => ws.on('message', raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'room_joined') { players.set(message.playerId, ws); resolve(); }
    }));
    ws.send(JSON.stringify({ type: 'set_name', name: `长名称玩家${index}ABCDEFGHIJKLMNO` }));
    ws.send(JSON.stringify({ type: 'join_room', code: roomCode }));
    await joined;
  }
  const start = page.getByRole('button', { name: 'Start Game', exact: true });
  await reachable(start, true); autoFold = true; await start.click();
  return { states, sent, stopOpponents: () => { autoFold = false; }, cleanup: async () => { for (const ws of sockets) ws.close(); } };
}
async function inspectAction(page, mode, name) {
  const fold = page.getByRole('button', { name: 'Fold', exact: true });
  await fold.click({ trial: true });
  for (const label of ['Fold', /^(Call|Check)/, /^(Raise|Bet)$/]) await reachable(page.getByRole('button', { name: label, exact: true }), true);
  const hand = page.getByLabel('我的手牌', { exact: true });
  await reachable(hand);
  assert.equal(await hand.getByRole('img').count(), 2, 'own cards remain beside controls');
  for (const seat of await page.getByRole('group', { name: /，筹码/ }).all()) await reachable(seat);
  await reachable(page.getByText('Pot:', { exact: true }).locator('..'));
  if (mode === 'solo') {
    const metrics = page.getByText('风格参数', { exact: true });
    assert.equal(await metrics.isVisible(), false, 'advice starts collapsed');
    await page.getByText('AI 建议', { exact: true }).click();
    await reachable(metrics);
    const close = page.getByRole('button', { name: '关闭建议' });
    await reachable(close, true); await close.click();
    assert.equal(await metrics.isVisible(), false, 'advice closes');
  }
  await reachable(fold, true);
  await page.screenshot({ path: `${output}/${name}-action.png` });
}
async function inspectSettlement(page, name, game) {
  const result = page.getByRole('region', { name: '本手结算' });
  await result.waitFor({ timeout: 20000 });
  for (const item of await result.locator(':scope > div').all()) await reachable(item);
  const again = page.getByRole('button', { name: 'Play Again', exact: true });
  await reachable(again, true);
  await page.screenshot({ path: `${output}/${name}-settlement.png` });
  game.stopOpponents?.();
  await again.click();
  await page.getByRole('button', { name: 'Fold', exact: true }).waitFor();
  await result.waitFor({ state: 'detached' });
  assert.equal(await result.count(), 0, 'next hand clears settlement');
}
try {
  const core = [{ width: 375, height: 667 }, { width: 667, height: 375 }];
  const reps = [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1366, height: 768 }];
  for (const viewport of [...core, ...reps]) for (const mode of ['solo', 'online']) {
    for (const seats of core.includes(viewport) ? [2, 6] : [viewport.width % 3 === 0 ? 6 : 2]) {
      const name = `${mode}-${seats}-${viewport.width}x${viewport.height}`;
      const page = await newPage(viewport); let game;
      try {
        game = await (mode === 'solo' ? soloSetup(page, seats) : onlineSetup(page, seats));
        await inspectAction(page, mode, name);
        if (viewport.width === 375 && seats === 2) {
          const readState = async () => ({
            hand: await page.getByLabel('我的手牌', { exact: true }).getByRole('img').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
            seats: await page.getByRole('group', { name: /，筹码/ }).evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
          });
          const before = await readState();
          const joins = game.sent.filter(message => ['create_room', 'join_room'].includes(message.type)).length;
          await page.setViewportSize({ width: 667, height: 375 });
          assert.deepEqual(await readState(), before, 'rotation preserves cards, chips and actor');
          assert.equal(game.sent.filter(message => ['create_room', 'join_room'].includes(message.type)).length, joins, 'rotation preserves connection');
          await page.setViewportSize(viewport);
        }
        await page.getByRole('button', { name: 'Fold', exact: true }).click();
        if (mode === 'online') assert(game.sent.some(message => message.type === 'player_action' && message.action === 'fold'), 'button sends actual action');
        await inspectSettlement(page, name, game);
        results.push({ name, action: 'pass', settlement: 'pass', nextHand: 'pass' });
        console.log(`PASS ${name}: lobby / action / settlement / next hand`);
      } finally { await game?.cleanup(); await page.close(); }
    }
  }
  assert.deepEqual(errors, [], 'no browser console/runtime errors');
} finally {
  await fs.writeFile(`${output}/results.json`, JSON.stringify({ results, errors, staticWarnings }, null, 2));
  await browser.close();
}
