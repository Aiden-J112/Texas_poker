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
// Vite 开发服务器首次加载要现场转换整条模块链，重载机器上可能超过默认 30 秒。
const navigationTimeout = Number(process.env.RESPONSIVE_NAV_TIMEOUT_MS) || 60_000;
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome' });
const results = [], errors = [];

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
  page.setDefaultNavigationTimeout(navigationTimeout);
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const url = message.location().url;
    errors.push({ url, message: message.text() });
  });
  await page.addInitScript(() => {
    let seed = 20261106;
    Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  });
  return page;
}
async function nextMessage(socket, predicate) {
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off('message', onMessage); reject(new Error('Timed out waiting for WebSocket state')); }, 10000);
    function onMessage(raw) {
      const message = JSON.parse(String(raw));
      if (!predicate(message)) return;
      clearTimeout(timer); socket.off('message', onMessage); resolve(message);
    }
    socket.on('message', onMessage);
  });
}
async function soloSetup(page, seats) {
  await page.goto(soloUrl);
  await page.getByLabel('Seats', { exact: true }).selectOption(String(seats));
  await page.getByLabel('Bots', { exact: true }).selectOption(String(seats - 1));
  for (const name of ['Seats', 'Bots', '全部设为', 'Bot 1 策略']) await reachable(page.getByLabel(name, { exact: true }), true);
  // Keep the layout check deterministic: rule-based bots answer suggestions synchronously.
  await page.getByLabel('全部设为', { exact: true }).selectOption('simple');
  const start = page.getByRole('button', { name: 'Start Game', exact: true });
  await reachable(start, true); await start.click();
  return { cleanup: async () => {}, sent: [], states: [] };
}
async function onlineSetup(page, seats, opponentAction = 'fold') {
  const states = [], sent = [], sockets = [], players = new Map();
  let hostId, roomCode, autoFold = false;
  page.on('websocket', socket => {
    socket.on('framereceived', ({ payload }) => {
      const message = JSON.parse(String(payload));
      if (message.type === 'room_joined') { hostId = message.playerId; roomCode = message.code; }
      if (message.type === 'game_state') {
        states.push(message.state);
        const current = message.state.currentPlayerId;
        if (autoFold && current !== hostId && players.has(current)) {
          const actor = message.state.players.find(player => player.id === current);
          const action = opponentAction === 'fold' ? 'fold' : actor.chipsInPot < message.state.currentBet ? 'call' : 'check';
          players.get(current).send(JSON.stringify({ type: 'player_action', action }));
        }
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
  return { states, sent, roomCode, hostId, sockets, stopOpponents: () => { autoFold = false; }, cleanup: async () => { for (const ws of sockets) ws.close(); } };
}
async function inspectAction(page, mode, name) {
  const fold = page.getByRole('button', { name: 'Fold', exact: true });
  await fold.click({ trial: true });
  for (const label of ['Fold', /^(Call|Check)/, /^(Raise|Bet)$/]) await reachable(page.getByRole('button', { name: label, exact: true }), true);
  const hand = page.getByLabel('我的手牌', { exact: true });
  await reachable(hand);
  const actor = page.getByRole('status', { name: '当前行动者', exact: true });
  await reachable(actor);
  const actorSeat = await page.getByRole('group', { name: /，当前行动者$/ }).getAttribute('aria-label');
  assert.equal(await actor.innerText(), `当前行动者：${actorSeat.split('，筹码')[0]}`, 'fixed status names the actual highlighted actor');
  await reachable(page.getByRole('region', { name: '手牌说明', exact: true }));
  assert.equal(await hand.getByRole('img').count(), 2, 'own cards remain beside controls');
  for (const seat of await page.getByRole('group', { name: /，筹码/ }).all()) await reachable(seat);
  await reachable(page.getByText('Pot:', { exact: true }).locator('..'));
  if (mode === 'solo') {
    const metrics = page.getByText('风格参数', { exact: true });
    assert.equal(await metrics.isVisible(), false, 'advice starts collapsed');
    await page.getByText('AI 建议', { exact: true }).click();
    await reachable(metrics);
    const close = page.getByRole('button', { name: '关闭建议' });
    const advice = close.locator('..');
    assert(await advice.evaluate(node => node.scrollHeight > node.clientHeight), 'long advice scrolls within its own region');
    await reachable(close, true); await close.click();
    assert.equal(await metrics.isVisible(), false, 'advice closes');
  }
  await reachable(fold, true);
  await page.screenshot({ path: `${output}/${name}-action.png` });
}
async function inspectCountdownRing(timer) {
  await timer.locator('svg').waitFor();
  const { gaps, tracesClockwise } = await timer.evaluate(element => {
    const pill = element.previousElementSibling.getBoundingClientRect();
    const path = element.querySelector('svg path');
    const ring = path.getBoundingClientRect();
    const start = path.getPointAtLength(0);
    const next = path.getPointAtLength(1);
    return {
      gaps: [pill.left - ring.left, pill.top - ring.top, ring.right - pill.right, ring.bottom - pill.bottom],
      tracesClockwise: next.x > start.x && next.y === start.y
    };
  });
  assert(Math.min(...gaps) > 1 && Math.max(...gaps) - Math.min(...gaps) < 0.5,
    `Countdown ring must be centered with equal clearance around the pill: ${gaps}`);
  assert(tracesClockwise, 'the arc traces clockwise, so its shrinking endpoint retreats counterclockwise');
}
// Text of the settlement, ignoring the online countdown so a ticking timer is
// not mistaken for a fresh hand. Queried without auto-waiting so a dismissed
// settlement reports null immediately.
async function settlementText(page) {
  const text = await page.evaluate(() => {
    const region = document.querySelector('[role="region"][aria-label="本手结算"]');
    return region instanceof HTMLElement ? region.innerText : null;
  }).catch(() => null);
  return text === null ? null : text.replace(/\b\d+:\d+\b/g, '');
}
// After 下一手 the next hand may never reach the human: a solo bot can fold
// first and win alone, and online opponents are stopped between hands. Wait for
// an enabled Fold button, a settlement different from the dismissed one, or the
// dismissed settlement staying gone (proves the new hand started).
async function waitForNextHand(page, dismissed, timeout = 20000) {
  const fold = page.getByRole('button', { name: 'Fold', exact: true });
  const deadline = Date.now() + timeout;
  let clearedSince = null;
  while (Date.now() < deadline) {
    if (await fold.isEnabled().catch(() => false)) return 'human';
    const current = await settlementText(page);
    if (current !== null && current !== dismissed) return 'settlement';
    if (current === null) {
      clearedSince ??= Date.now();
      if (Date.now() - clearedSince >= 500) return 'started';
    } else {
      clearedSince = null;
    }
    await page.waitForTimeout(100);
  }
  throw new Error('next hand reached neither a human turn nor a new settlement ' +
    `(fold=${await fold.count()}, enabled=${await fold.isEnabled().catch(() => false)}, ` +
    `actor=${await page.getByRole('status', { name: '当前行动者', exact: true }).innerText().catch(() => 'unknown')}, ` +
    `settlement=${JSON.stringify(await settlementText(page))}, dismissed=${JSON.stringify(dismissed)})`);
}
async function inspectSettlement(page, name, game, verifyShowHand, mode, seats) {
  const result = page.getByRole('region', { name: '本手结算' });
  await result.waitFor({ timeout: 20000 });
  // Six-handed fold wins render no pot breakdown; only guard the label when one is shown.
  if (await result.getByText(/^(Main Pot|Side Pot|未跟注返还)/).count() > 0) {
    assert.equal(await result.getByText(/^Main Pot:/).count(), 1, 'fold-win main pot is not mislabeled as an uncalled return');
  }
  if (mode === 'solo' && seats === 2) {
    const winner = page.getByRole('group', { name: /^Bot 1/ });
    assert.equal(await winner.getByRole('img', { name: '牌背', exact: true }).count(), 2,
      'solo fold winner stays face down');
  }
  for (const item of await result.locator(':scope > div').all()) await reachable(item);
  const again = page.getByRole('button', { name: '下一手', exact: true });
  await reachable(again, true);
  if (game.states.length > 0) await inspectCountdownRing(result.getByRole('timer'));
  const opponent = verifyShowHand ? page.getByRole('group', { name: /^长名称玩家1/ }) : null;
  if (opponent) {
    const backs = opponent.getByRole('img', { name: '牌背', exact: true });
    assert.equal(await backs.count(), 2, 'the fold winner starts face down');
    const request = { type: 'show_hand', code: game.roomCode, handNumber: game.states.at(-1).handNumber };
    const show = result.getByRole('button', { name: 'Show Hand', exact: true });
    await reachable(show, true);
    const peer = game.sockets[0];
    const revealed = nextMessage(peer, message => message.type === 'game_state' &&
      message.state.players.find(player => player.id === game.hostId)?.cards.length === 2);
    await show.click();
    await revealed;
    await show.waitFor({ state: 'detached' });
    assert.deepEqual(game.sent.find(message => message.type === 'show_hand'), request);
    peer.send(JSON.stringify(request));
    await backs.first().waitFor({ state: 'detached' });
    assert.equal(await opponent.getByRole('img', { name: /[♥♦♣♠]$/ }).count(), 2);
  }
  await page.screenshot({ path: `${output}/${name}-settlement.png` });
  game.stopOpponents?.();
  let dismissed = await settlementText(page);
  for (let attempts = 0; ; attempts += 1) {
    assert(attempts < 5, 'next hand never starts');
    await again.click();
    if (await waitForNextHand(page, dismissed) !== 'settlement') break;
    // The bot folded first and won alone; dismiss that settlement and try again.
    dismissed = await settlementText(page);
  }
  assert.notEqual(await settlementText(page), dismissed, 'next hand clears settlement');
  if (opponent) {
    assert.equal(await opponent.getByRole('img', { name: '牌背' }).count(), 2);
  }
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
            seats: await page.getByRole('group', { name: /，筹码/ }).evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
            actor: await page.getByRole('status', { name: '当前行动者', exact: true }).innerText(),
            onlineActor: game.states.at(-1)?.currentPlayerId
          });
          const before = await readState();
          const joins = game.sent.filter(message => ['create_room', 'join_room'].includes(message.type)).length;
          await page.setViewportSize({ width: 667, height: 375 });
          assert.deepEqual(await readState(), before, 'rotation preserves cards, chips and actor');
          assert.equal(game.sent.filter(message => ['create_room', 'join_room'].includes(message.type)).length, joins, 'rotation preserves connection');
          await reachable(page.getByRole('status', { name: '当前行动者', exact: true }));
          assert.match(before.actor, /当前行动者：.+/, 'actor is explicitly visible beside controls');
          await page.setViewportSize(viewport);
        }
        await page.getByRole('button', { name: 'Fold', exact: true }).click();
        if (mode === 'online') assert(game.sent.some(message => message.type === 'player_action' && message.action === 'fold'), 'button sends actual action');
        await inspectSettlement(page, name, game, mode === 'online' && seats === 2 && viewport === core[0], mode, seats);
        results.push({ name, action: 'pass', settlement: 'pass', nextHand: 'pass' });
        console.log(`PASS ${name}: lobby / action / settlement / next hand`);
      } finally { await game?.cleanup(); await page.close(); }
    }
  }
  // Raise an unequal-stack six-player table through the real All In + Raise
  // buttons. Every opponent responds through the production WebSocket protocol.
  for (const viewport of core) {
    const page = await newPage(viewport); let game;
    try {
      game = await onlineSetup(page, 6, 'call');
      const slider = page.getByRole('slider');
      assert.equal(await slider.getAttribute('aria-valuemin'), '10');
      assert.equal(await slider.getAttribute('aria-valuemax'), '990', 'raise increment excludes the 10 call');
      await page.getByRole('button', { name: 'All In', exact: true }).click();
      assert.equal(await slider.getAttribute('aria-valuenow'), '990');
      await reachable(page.getByText('本次投入 $1000', { exact: true }));
      await page.getByRole('button', { name: 'Raise', exact: true }).click();
      const result = page.getByRole('region', { name: '本手结算' });
      await result.waitFor({ timeout: 20000 });
      const request = game.sent.find(message => message.type === 'player_action' && message.action === 'raise');
      assert.equal(request?.amount, 990, 'All In sends raiseSize, not total contribution');
      const settlement = game.states.findLast(state => state.showdownSummary)?.showdownSummary;
      assert(settlement.pots.length >= 5, 'real all-in produces multiple side pots');
      assert.equal(await page.getByRole('group', { name: /，筹码/ }).getByRole('img', { name: /[♥♦♣♠]$/ }).count(), 12,
        'all six live hands are face up, including the losers');
      assert.equal(await result.getByRole('button', { name: 'Show Hand', exact: true }).count(), 0);
      assert.equal(settlement.totalPot, 3200, 'summary accounts for every contribution including return');
      assert.deepEqual(settlement.pots.map(pot => pot.amount), [900, 500, 600, 600, 400, 200]);
      assert.equal(settlement.pots.at(-1).eligiblePlayerIds.length, 1, 'unmatched 200 belongs only to its original player');
      await reachable(result.getByText(/未跟注返还: \$200/));
      for (const pot of await result.getByText(/^(Main Pot|Side Pot)/).all()) await reachable(pot);
      for (const row of await result.locator(':scope > div').all()) await reachable(row);
      await reachable(page.getByRole('region', { name: '手牌说明', exact: true }));
      await page.screenshot({ path: `${output}/online-6-${viewport.width}x${viewport.height}-side-pots.png` });
      results.push({ name: `online-6-${viewport.width}x${viewport.height}-side-pots`, potEntries: settlement.pots.length, contestedPots: 5, returned: 200, raiseSize: request.amount });
    } finally { await game?.cleanup(); await page.close(); }
  }
  // A real browser joins an existing room in the short stack seat. The host
  // raises to 200; the browser must show its actual remaining 140, not 190.
  for (const viewport of core) {
    const page = await newPage(viewport);
    const host = new WebSocket(wsUrl);
    try {
      await new Promise(resolve => host.once('open', resolve));
      const created = nextMessage(host, message => message.type === 'room_joined');
      host.send(JSON.stringify({ type: 'create_room' }));
      const room = await created;
      host.send(JSON.stringify({ type: 'configure_room', seatCount: 2, botCount: 0 }));
      const sent = [], states = [];
      page.on('websocket', socket => {
        socket.on('framesent', ({ payload }) => sent.push(JSON.parse(String(payload))));
        socket.on('framereceived', ({ payload }) => {
          const message = JSON.parse(String(payload));
          if (message.type === 'game_state') states.push(message.state);
        });
      });
      await page.goto(onlineUrl);
      await page.getByText('状态：在线', { exact: true }).waitFor();
      await page.getByPlaceholder('输入昵称').fill('短码玩家甲乙丙丁戊己庚辛壬癸');
      await page.getByPlaceholder('例如 ABC12').fill(room.code);
      const join = page.getByRole('button', { name: '加入房间', exact: true });
      await reachable(join, true); await join.click();
      await page.getByText('等待房主开始游戏...', { exact: true }).waitFor();
      const started = nextMessage(host, message => message.type === 'game_state' && message.state.stage === 'pre-flop');
      host.send(JSON.stringify({ type: 'start_game' })); await started;
      host.send(JSON.stringify({ type: 'player_action', action: 'raise', amount: 190 }));
      const call = page.getByRole('button', { name: 'Call 140 (All-in)', exact: true });
      await call.waitFor(); await reachable(call, true);
      await reachable(page.getByRole('button', { name: '返回大厅', exact: true }), true);
      assert.equal(await page.getByRole('button', { name: /^(Raise|Bet|All In)$/ }).count(), 0, 'short call has no raise controls');
      await page.screenshot({ path: `${output}/online-2-${viewport.width}x${viewport.height}-short-call.png` });
      await call.click();
      await page.getByRole('region', { name: '本手结算' }).waitFor({ timeout: 20000 });
      assert(sent.some(message => message.type === 'join_room' && message.code === room.code), 'join button sends requested room code');
      assert(sent.some(message => message.type === 'player_action' && message.action === 'call'), 'short call button sends actual action');
      const summary = states.findLast(state => state.showdownSummary)?.showdownSummary;
      assert.equal(summary.totalPot, 350);
      assert.deepEqual(summary.pots.map(pot => pot.amount), [300, 50], 'short call forms 300 contested and returns 50');
      await reachable(page.getByRole('region', { name: '本手结算' }).getByText(/未跟注返还: \$50/));
      await reachable(page.getByRole('region', { name: '手牌说明', exact: true }));
      results.push({ name: `online-2-${viewport.width}x${viewport.height}-short-call`, actualCall: 140, contestedPot: 300, returned: 50 });
    } finally { host.close(); await page.close(); }
  }
  {
    const page = await newPage({ width: 375, height: 667 });
    const host = new WebSocket(wsUrl);
    try {
      await new Promise(resolve => host.once('open', resolve));
      const created = nextMessage(host, message => message.type === 'room_joined');
      host.send(JSON.stringify({ type: 'create_room', seatCount: 2, botCount: 0 }));
      const room = await created;
      await page.goto(onlineUrl);
      await page.getByText('状态：在线', { exact: true }).waitFor();
      await page.getByPlaceholder('例如 ABC12').fill(room.code);
      await page.getByRole('button', { name: '加入房间', exact: true }).click();
      await page.getByText('等待房主开始游戏...', { exact: true }).waitFor();
      const started = nextMessage(host, message => message.type === 'game_state' && message.state.canHumanAct);
      host.send(JSON.stringify({ type: 'start_game' }));
      await started;
      host.send(JSON.stringify({ type: 'player_action', action: 'call' }));
      await page.getByRole('button', { name: 'Fold', exact: true }).and(page.locator(':enabled')).waitFor();
      const leave = page.getByRole('button', { name: '返回大厅', exact: true });
      await reachable(leave, true);
      const settled = nextMessage(host, message => message.type === 'game_state' && message.state.stage === 'showdown');
      await leave.click();
      await page.getByRole('button', { name: '创建房间', exact: true }).waitFor();
      const { state } = await settled;
      assert.equal(state.showdownWinnerId, room.playerId);
      assert.equal(state.canStartHand, false);
      assert.equal(state.pot, 0);
      results.push({ name: 'online-2-375x667-leave-during-hand', lobby: true, settlement: true, canStartHand: false });
    } finally { host.close(); await page.close(); }
  }
  {
    const viewport = { width: 375, height: 667 };
    const [host, smallBlind, bigBlind] = await Promise.all(Array.from({ length: 3 }, () => newPage(viewport)));
    const latest = new Map();
    const startRequests = [];
    try {
      await smallBlind.emulateMedia({ reducedMotion: 'reduce' });
      for (const page of [host, smallBlind, bigBlind]) {
        page.on('websocket', socket => {
          socket.on('framereceived', ({ payload }) => {
            const message = JSON.parse(String(payload));
            if (message.type === 'game_state') latest.set(page, message.state);
          });
          socket.on('framesent', ({ payload }) => {
            const message = JSON.parse(String(payload));
            if (message.type === 'start_game') startRequests.push(message);
          });
        });
        await page.goto(onlineUrl);
        await page.getByText('状态：在线', { exact: true }).waitFor();
      }
      await host.getByRole('button', { name: '创建房间', exact: true }).click();
      await host.getByLabel('Seats', { exact: true }).selectOption('3');
      await host.getByLabel('Bots', { exact: true }).selectOption('0');
      const roomLabel = await host.getByText(/^房间 [A-Z0-9]{5}$/).innerText();
      const code = roomLabel.slice(-5);
      for (const [page, name] of [[smallBlind, '留下的玩家'], [bigBlind, '断开的玩家']]) {
        await page.getByPlaceholder('输入昵称').fill(name);
        await page.getByPlaceholder('例如 ABC12').fill(code);
        await page.getByRole('button', { name: '加入房间', exact: true }).click();
        await page.getByText('等待房主开始游戏...', { exact: true }).waitFor();
      }
      await host.getByRole('button', { name: 'Start Game', exact: true }).click();
      await host.getByRole('button', { name: /^Call 10$/ }).click();
      await bigBlind.close();
      const offlineSeat = host.getByRole('group', { name: /^断开的玩家，筹码/ });
      const offlineBadge = offlineSeat.getByText('掉线 · 保留座位', { exact: true });
      await offlineBadge.waitFor();
      await smallBlind.getByRole('button', { name: 'Fold', exact: true }).click();
      const settlement = host.getByRole('region', { name: '本手结算' });
      await settlement.waitFor();
      assert.equal(await settlement.getByText(/参与名单已变化/).count(), 0);
      const timers = [host, smallBlind].map(page => page.getByRole('timer'));
      for (const timer of timers) {
        await inspectCountdownRing(timer);
        assert.match(await timer.innerText(), /^\d+ 秒后自动发牌$/);
      }
      await smallBlind.getByText('自动发牌', { exact: true }).waitFor();
      assert.equal(await smallBlind.getByRole('button', { name: '下一手', exact: true }).count(), 0);
      const guestArc = timers[1].locator('svg path').last();
      assert.equal(await guestArc.evaluate(path => getComputedStyle(path).animationName), 'none');
      const firstResult = latest.get(host);
      assert.equal(latest.get(smallBlind).nextHandDeadline, firstResult.nextHandDeadline);

      const next = host.getByRole('button', { name: '下一手', exact: true });
      const actions = await settlement.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().top));
      assert.equal(actions.length, 3);
      assert(Math.max(...actions) - Math.min(...actions) < 0.5, 'settlement actions fit on one row at 375px');
      await host.waitForFunction(() => {
        const arc = document.querySelector('.poker-next-hand-progress');
        return arc && Number.parseFloat(getComputedStyle(arc).strokeDashoffset) >= 25;
      }, undefined, { timeout: 5000 });
      const guestOffset = Number(await guestArc.getAttribute('stroke-dashoffset'));
      assert(guestOffset > 0 && guestOffset % 10 === 0, 'reduced motion updates the ring once per second');
      await settlement.screenshot({ path: `${output}/online-next-hand-countdown.png` });
      await smallBlind.getByRole('region', { name: '本手结算' })
        .screenshot({ path: `${output}/online-next-hand-countdown-guest.png` });

      assert.equal(await next.isEnabled(), true);
      await next.click();
      await settlement.waitFor({ state: 'detached' });
      await offlineBadge.waitFor();
      await smallBlind.getByLabel('我的手牌', { exact: true }).getByRole('img').first().waitFor();
      const previousSeat = firstResult.players.find(player => player.name === '断开的玩家');
      const sittingOut = latest.get(host).players.find(player => player.id === previousSeat.id);
      assert.equal(sittingOut.seatIndex, previousSeat.seatIndex);
      assert.equal(sittingOut.chips, previousSeat.chips);
      assert.equal(sittingOut.chipsInPot, 0);
      assert.equal(sittingOut.isDealer, false);
      assert.equal(sittingOut.isActive, false);
      assert.deepEqual(startRequests, [{ type: 'start_game' }, { type: 'start_game', handNumber: firstResult.handNumber }]);
      results.push({ name: 'online-3-375x667-disconnect-continues', settlement: true, nextHand: true });
      console.log('PASS online-3-375x667-disconnect-continues: closing a guest tab leaves two players able to deal again');

      await smallBlind.getByRole('button', { name: 'Fold', exact: true }).click();
      for (const timer of timers) await timer.waitFor();
      const secondResult = latest.get(host);
      assert.equal(secondResult.handNumber, firstResult.handNumber + 1);
      assert.equal(latest.get(smallBlind).nextHandDeadline, secondResult.nextHandDeadline);
      await Promise.all(timers.map(timer => timer.waitFor({ state: 'detached', timeout: 15000 })));
      assert.equal(startRequests.length, 2, 'no browser sends a start request when the countdown expires');
      for (const page of [host, smallBlind]) {
        assert.equal(latest.get(page).handNumber, secondResult.handNumber + 1);
        assert.equal(latest.get(page).pot, 15);
      }

      await host.getByRole('button', { name: 'Fold', exact: true }).click();
      for (const timer of timers) await timer.waitFor();
      await smallBlind.close();
      await timers[0].waitFor({ state: 'detached' });
      await settlement.getByRole('status').filter({ hasText: '至少两名有筹码玩家' }).waitFor();
      assert.equal(await next.isDisabled(), true);
      results.push({ name: 'online-2-375x667-next-hand-countdown', centeredRing: true, reducedMotion: true, sharedDeadline: true, earlyStart: true, autoStart: true, cancelled: true });
      console.log('PASS online-2-375x667-next-hand-countdown: both clients show the shared timer, deal automatically, and stop when one leaves');
    } finally {
      await Promise.all([host, smallBlind, bigBlind].filter(page => !page.isClosed()).map(page => page.close()));
    }
  }
  // Solo god view: hole cards, seat badges, the seat detail panel and the showdown timeline.
  for (const viewport of [{ width: 375, height: 667 }, { width: 1366, height: 768 }]) {
    const page = await newPage(viewport);
    let game;
    try {
      game = await soloSetup(page, 3);
      const toggle = page.getByTestId('god-view-toggle');
      await reachable(toggle, true); await toggle.click();
      const botSeat = page.getByRole('group', { name: /^Bot 1，筹码/ });
      await botSeat.getByRole('img', { name: /[♥♦♣♠]$/ }).first().waitFor();
      assert.equal(await botSeat.getByRole('img', { name: /[♥♦♣♠]$/ }).count(), 2,
        'god view turns both bot hole cards face up');
      assert.equal(await page.getByTestId('hand-decisions-open').count(), 0,
        'the timeline button is hidden before showdown');

      const fold = page.getByRole('button', { name: 'Fold', exact: true });
      await reachable(fold, true); await fold.click();

      const badge = page.getByTestId('bot-decision-badge-1');
      await badge.waitFor({ timeout: 10000 });
      await reachable(badge);
      await badge.click();
      const detail = page.getByTestId('bot-decision-detail');
      await detail.waitFor();
      await reachable(detail);
      await detail.getByText('配置档位', { exact: true }).waitFor();
      await page.screenshot({ path: `${output}/solo-god-view-${viewport.width}x${viewport.height}-detail.png` });
      await detail.getByRole('button', { name: '关闭', exact: true }).first().click();
      await detail.waitFor({ state: 'detached' });

      const settlement = page.getByRole('region', { name: '本手结算' });
      await settlement.waitFor({ timeout: 20000 });
      const open = page.getByTestId('hand-decisions-open');
      await open.waitFor();
      assert.equal(await page.getByTestId('hand-decisions-drawer').count(), 0,
        'the showdown timeline never opens by itself');
      await reachable(open, true);
      await open.click();

      const drawer = page.getByTestId('hand-decisions-drawer');
      await drawer.waitFor();
      await reachable(drawer);
      await drawer.getByTestId('hand-decisions-stage-betting').waitFor();
      const contextRows = drawer.getByTestId('hand-decision-context');
      assert((await contextRows.count()) >= 1, 'the human action stays in the timeline as context');
      assert.match(await contextRows.first().innerText(), /真人/);
      const card = drawer.getByTestId('hand-decision-card').first();
      await card.waitFor();
      await card.locator('summary').click();
      await card.getByText('配置档位', { exact: true }).waitFor();
      await card.getByText('实际来源', { exact: true }).waitFor();
      const drawerBox = await drawer.boundingBox();
      assert(drawerBox, 'the timeline drawer has a measurable box');
      assert(drawerBox.height < viewport.height, 'the timeline is a panel, not a full-screen takeover');
      await page.screenshot({ path: `${output}/solo-god-view-${viewport.width}x${viewport.height}-timeline.png` });

      await drawer.getByRole('button', { name: '关闭', exact: true }).first().click();
      await drawer.waitFor({ state: 'detached' });
      assert.equal(await settlement.isVisible(), true, 'closing the drawer keeps the showdown result');
      await toggle.click();
      assert.equal(await page.getByTestId('hand-decisions-open').count(), 0,
        'closing god view hides the timeline button');
      assert.equal(await botSeat.getByRole('img', { name: /[♥♦♣♠]$/ }).count(), 0,
        'closing god view stops revealing the folded bot hole cards');
      results.push({ name: `solo-god-view-${viewport.width}x${viewport.height}`, cards: 'face-up', badge: true, timeline: true });
      console.log(`PASS solo-god-view-${viewport.width}x${viewport.height}: cards / badge / detail / showdown timeline`);
    } finally { await game?.cleanup(); await page.close(); }
  }
  assert.deepEqual(errors, [], 'no browser console/runtime errors');
} finally {
  await fs.writeFile(`${output}/results.json`, JSON.stringify({ results, errors }, null, 2));
  await browser.close();
}
