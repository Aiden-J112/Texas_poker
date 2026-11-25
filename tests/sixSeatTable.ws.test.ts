import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TalibusDecisionEvent } from '../server/createPokerServer';
import { GameClient, startWsGame } from './helpers/wsGame';

/**
 * 六座大厅与混合牌桌连续对局（#47）。
 *
 * 规则依据：docs/德州扑克流程与行为逻辑规范.md 第 8 节第 7、8、9、12、14 条与第 9 节。
 * 全部用公开协议消息驱动，不读 Hub 内部状态。
 */

/** 可控随机源：让真人＋电脑的连续多手可复现。 */
const originalRandom = Math.random;
let seed = 20261124;
Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);

const passiveAction = (state: any) => state.humanValidActions.includes('check') ? 'check' : 'call';

/** 各端应完全一致的公共状态：剔除只属于单个观看者的字段。 */
const publicState = (state: any) => {
  const { amountToCall: _amount, canHumanAct: _canAct, humanValidActions: _actions, canShowHand: _canShow, showdownSummary, ...shared } = state;
  const { handResults: _hands, ...settlement } = showdownSummary ?? {};
  return { ...shared, settlement, players: state.players.map(({ cards: _cards, ...player }: any) => player) };
};

const chipsInPlay = (state: any) =>
  state.players.reduce((sum: number, player: any) => sum + player.chips, 0);

const totalChips = (state: any) => state.pot + chipsInPlay(state);

async function until(predicate: () => boolean, label: string, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function startTable(options: {
  seatCount: number;
  botCount: number;
  humans: number;
  botProfiles?: string[];
  stacks?: number[];
  events?: TalibusDecisionEvent[];
}) {
  const poker = await startWsGame({
    initialChips: options.stacks ?? Array.from({ length: options.seatCount }, () => 1000),
    stageTransitionDelayMs: 5,
    talibus: { infer: async () => { const output = new Float32Array(13); output[2] = 1; return output; } },
    onTalibusDecision: event => { options.events?.push(event); }
  });
  try {
    const clients = await Promise.all(Array.from({ length: options.humans }, () => GameClient.connect(poker.url)));
    clients[0].send({
      type: 'create_room',
      seatCount: options.seatCount,
      botCount: options.botCount,
      botProfiles: options.botProfiles
    });
    const seats = [await clients[0].waitFor(message => message.type === 'room_joined')];
    for (const client of clients.slice(1)) {
      client.send({ type: 'join_room', code: seats[0].code });
      seats.push(await client.waitFor(message => message.type === 'room_joined'));
    }
    const lobby = await clients[0].waitFor(message =>
      message.type === 'room_state' && message.players.length === options.humans + options.botCount);
    return { ...poker, clients, seats, lobby };
  } catch (error) {
    await poker.close();
    throw error;
  }
}

async function startNextHand(clients: GameClient[], settled: any) {
  const host = clients[0];
  host.send({ type: 'start_game', handNumber: settled.handNumber });
  await until(() => clients.every(client => (client.latestState()?.handNumber ?? 0) > settled.handNumber),
    `hand after ${settled.handNumber} to start`);
  return clients[0].latestState();
}

/** 用被动动作（能过牌就过牌，否则跟注）把当前手推到摊牌。 */
async function playToShowdown(clients: GameClient[], handNumber: number) {
  let lastTurn = '';
  for (let step = 0; step < 8000; step++) {
    const states = clients.map(client => client.latestState());
    if (states.every(state => state?.handNumber === handNumber && state.stage === 'showdown')) return states[0];
    const acting = clients.findIndex(client => {
      const state = client.latestState();
      return state?.handNumber === handNumber && state.canHumanAct;
    });
    if (acting >= 0) {
      const state = clients[acting].latestState();
      const turn = `${state.stage}:${state.actionIndex}:${state.currentPlayerId}:${state.currentBet}`;
      if (turn !== lastTurn) {
        lastTurn = turn;
        clients[acting].send({
          type: 'player_action',
          action: passiveAction(state),
          requestId: `${handNumber}-${turn}`
        });
      }
    }
    await sleep(5);
  }
  throw new Error(`Hand ${handNumber} did not reach showdown`);
}

/** 让其他真人轮流行动，直到 `predicate()` 成立（用于把行动点交给指定座位）。 */
async function actUntil(clients: GameClient[], handNumber: number, predicate: () => boolean) {
  let lastTurn = '';
  for (let step = 0; step < 8000; step++) {
    if (predicate()) return;
    const states = clients.map(client => client.latestState());
    const acting = clients.findIndex(client => {
      const state = client.latestState();
      return state?.handNumber === handNumber && state.canHumanAct;
    });
    if (acting >= 0) {
      const state = clients[acting].latestState();
      const turn = `${state.stage}:${state.actionIndex}:${state.currentPlayerId}:${state.currentBet}`;
      if (turn !== lastTurn) {
        lastTurn = turn;
        clients[acting].send({
          type: 'player_action',
          action: passiveAction(state),
          requestId: `${handNumber}-${turn}`
        });
      }
    }
    await sleep(5);
  }
  throw new Error(`Hand ${handNumber} never reached the expected action point`);
}

/**
 * 逐端核对底牌可见性。
 *
 * 座位可见他人底牌只有两个来源：
 * - 本手结算时获奖者自动亮牌（`payouts`）；
 * - 本手有人全下且所有剩余下注结束后，规则第 9 节第 2 条要求所有仍持有有效手牌的
 *   玩家一起公开（`showdownSummary.allInPlayerIds` 非空）。这会早于摊牌态发生，
 *   且公布后不会撤回，所以按手记一次「已公开」即可。
 * 折叠者永远不会被公开；结算明细也不得描述看不见的牌。
 */
function assertNoCardLeak(clients: GameClient[], selfIds: number[]) {
  const tabled = new Map<string, Set<number>>();
  for (const [viewer, client] of clients.entries()) {
    const selfId = selfIds[viewer];
    for (const message of client.messages) {
      if (message.type !== 'game_state') continue;
      const state = message.state;
      const handKey = `${viewer}:${state.handNumber}`;
      const revealed = tabled.get(handKey) ?? new Set<number>();
      tabled.set(handKey, revealed);
      const payouts = state.showdownSummary?.payouts ?? [];
      for (const player of state.players) {
        if (player.id === selfId || player.cards.length === 0) continue;
        // 本手已确认自动公开（有人全下后到底）：之后同手的快照继续可见属于正常。
        if (revealed.has(player.id)) continue;
        const winnerReveal = state.stage === 'showdown' &&
          payouts.some((payout: any) => payout.playerId === player.id);
        const settledRunoutReveal = (state.showdownSummary?.allInPlayerIds ?? []).length > 0;
        // 规则 9.2：至少两人需要比牌、有人在局全下，且所有剩余下注结束后，
        // 在摊牌态之前就公开全部仍持有效手牌者。该帧还没有 showdownSummary，
        // 只能从公开状态判断「下注已结束 + 有人在局全下」。
        const livePlayers = state.players.filter((item: any) => item.isActive);
        const bettingClosed = livePlayers.length >= 2 &&
          livePlayers.every((item: any) => item.chipsInPot === 0);
        const earlyRunoutReveal = bettingClosed && livePlayers.some((item: any) => item.chips === 0);
        assert.ok(winnerReveal || settledRunoutReveal || earlyRunoutReveal,
          `seat ${player.id} cards leaked to seat ${selfId} during ${state.stage} (hand ${state.handNumber}) ` +
          `| actionIndex=${state.actionIndex} pot=${state.pot} ` +
          `players=${JSON.stringify(state.players.map((p: any) => ({ id: p.id, chips: p.chips, pot: p.chipsInPot, active: p.isActive, cards: p.cards.length })))}`);
        assert.equal(player.isActive, true,
          `a folded seat (${player.id}) must never be revealed to ${selfId}`);
        revealed.add(player.id);
      }
      const own = state.players.find((player: any) => player.id === selfId);
      if (own && state.stage !== 'showdown' && own.isActive) {
        assert.equal(own.cards.length, 2, 'a seated human always sees their own hole cards');
      }
      if (state.stage === 'showdown' && state.showdownSummary?.reason === 'cards') {
        for (const hand of state.showdownSummary.handResults) {
          const player = state.players.find((item: any) => item.id === hand.playerId);
          assert.ok(player && player.cards.length === 2,
            'a settlement detail never describes a hidden hand');
        }
      }
    }
  }
}

await test('六座大厅的座位与电脑档位和开局一致，配置收敛到真人＋电脑最多六座', async () => {
  const table = await startTable({
    seatCount: 6,
    botCount: 3,
    humans: 3,
    botProfiles: ['simple', 'jax', 'talibus']
  });
  try {
    const [host, second, third] = table.clients;
    const lobby = table.lobby;
    assert.equal(lobby.seatCount, 6);
    assert.equal(lobby.botCount, 3);
    assert.deepEqual(lobby.players.map((player: any) => [player.seatIndex, player.name, player.isAI]), [
      [0, 'Player 1', false], [1, 'Player 2', false], [2, 'Player 3', false],
      [3, 'Bot 1', true], [4, 'Bot 2', true], [5, 'Bot 3', true]
    ]);
    assert.deepEqual(lobby.players.filter((player: any) => player.isAI).map((player: any) => player.botProfile),
      ['simple', 'jax', 'talibus']);

    // 座位数不能小于已在桌的真人数：拒绝而不是留下「3 人坐 2 座」的不可开局配置。
    const shrinkAt = host.messages.length;
    host.send({ type: 'configure_room', seatCount: 2, botCount: 0 });
    const rejected = await host.waitFor(message => message.type === 'error' || message.type === 'room_state', shrinkAt);
    assert.equal(rejected.type, 'error');
    assert.match(rejected.message, /真人数量/);
    assert.equal(host.messages.slice(shrinkAt).some(message => message.type === 'room_state'), false,
      'a rejected shrink must not broadcast a half-applied lobby');

    // 可用的收敛方向：座位数容纳真人时，电脑数量被压到 seatCount - 真人数。
    const convergeAt = host.messages.length;
    host.send({ type: 'configure_room', seatCount: 4, botCount: 3, botProfiles: ['talibus', 'talibus', 'talibus'] });
    const converged = await host.waitFor(message => message.type === 'room_state', convergeAt);
    assert.equal(converged.botCount, 1);
    assert.deepEqual(converged.botProfiles, ['talibus']);
    assert.deepEqual(converged.players.map((player: any) => [player.seatIndex, player.isAI]), [
      [0, false], [1, false], [2, false], [3, true]
    ]);
    assert.equal(converged.players.length, 4, '真人与电脑合计不超过座位数');

    // 回到六座混合配置后开局：开局座位与大厅座位逐座一致。
    const restoreAt = host.messages.length;
    host.send({ type: 'configure_room', seatCount: 6, botCount: 3, botProfiles: ['simple', 'jax', 'talibus'] });
    const restored = await host.waitFor(message => message.type === 'room_state' && message.botCount === 3, restoreAt);
    assert.deepEqual(restored.players.map((player: any) => [player.seatIndex, player.name, player.isAI]),
      lobby.players.map((player: any) => [player.seatIndex, player.name, player.isAI]));

    const startAt = host.messages.length;
    host.send({ type: 'start_game' });
    const opening = (await host.waitFor(message => message.type === 'game_state', startAt)).state;
    assert.deepEqual(opening.players.map((player: any) => [player.seatIndex, player.name, player.isAI]),
      lobby.players.map((player: any) => [player.seatIndex, player.name, player.isAI]),
      'lobby seat numbers must match the seats actually dealt');
    assert.deepEqual(opening.players.filter((player: any) => player.isAI).map((player: any) => player.botProfile),
      ['simple', 'jax', 'talibus']);
    assert.equal(new Set(opening.players.map((player: any) => player.seatIndex)).size, 6);

    // 服务端归一化：六座上限与「至少留一个真人位」。
    const probe = await GameClient.connect(table.url);
    probe.send({ type: 'create_room', seatCount: 9, botCount: 9 });
    const clamped = await probe.waitFor(message => message.type === 'room_joined');
    assert.equal(clamped.seatCount, 6, 'seat count is capped at six');
    assert.equal(clamped.botCount, 5, 'bots never take the last remaining human seat');
    await probe.waitFor(message => message.type === 'room_state' && message.players.length === 6);
    probe.ws.close();
    assert.equal(second.messages.filter(message => message.type === 'game_state').at(-1)?.seatCount, 6);
    assert.equal(third.messages.filter(message => message.type === 'game_state').at(-1)?.seatCount, 6);
    console.log('PASS six-seat lobby matches the dealt seats, invalid shrink is rejected, and seat/bot counts converge');
  } finally { await table.close(); }
});

await test('六座混合桌（3 真人＋3 电脑）连打三手：公共状态一致、底牌不泄漏、筹码守恒、档位按槽位生效', async () => {
  const events: TalibusDecisionEvent[] = [];
  const table = await startTable({
    seatCount: 6,
    botCount: 3,
    humans: 3,
    botProfiles: ['simple', 'jax', 'talibus'],
    events
  });
  try {
    const [host, second, third] = table.clients;
    const ids = table.seats.map(seat => seat.playerId);
    const startAt = host.messages.length;
    host.send({ type: 'start_game' });
    let settled = (await host.waitFor(message => message.type === 'game_state', startAt)).state;
    assert.equal(totalChips(settled), 6000);

    for (let hand = 0; hand < 3; hand++) {
      settled = await playToShowdown(table.clients, settled.handNumber);
      for (const state of table.clients.map(client => client.latestState())) {
        assert.deepEqual(publicState(state), publicState(table.clients[0].latestState()),
          'all six seats receive the same public state');
        assert.equal(state.pot, 0, 'the settled hand leaves nothing in the pot');
        assert.equal(chipsInPlay(state), 6000, 'chips are conserved across the mixed table');
        assert.equal(state.showdownSummary.totalPot,
          state.showdownSummary.payouts.reduce((sum: number, payout: any) => sum + payout.amount, 0),
          'every contested chip is paid out');
      }
      assert.deepEqual(table.clients.map(client => client.latestState().players.filter((player: any) => player.isAI)
        .map((player: any) => player.botProfile)), Array.from({ length: 3 }, () => ['simple', 'jax', 'talibus']));
      if (hand < 2) {
        const next = await startNextHand(table.clients, settled);
        assert.equal(totalChips(next), 6000, 'a new deal never creates or destroys chips');
        settled = next;
      }
    }

    const botSeatIds = table.clients[0].latestState().players.filter((player: any) => player.isAI).map((player: any) => player.id);
    assert.equal(events.length > 0, true, 'the Talibus seat acts at least once in three hands');
    assert.equal(events.every(event => event.playerId === botSeatIds[2]), true,
      'only the third (Talibus) slot calls the model; simple and Jax slots never do');
    assertNoCardLeak(table.clients, ids);
    for (const client of table.clients) assert.equal(client.latestState().players.length, 6);
    console.log('PASS six-seat mixed table plays three hands; public state agrees, cards stay private, 6000 chips conserved, slot profiles hold');
  } finally { await table.close(); }
});

await test('六座纯真人桌连打两手：六端公共状态一致且逐端只见自己的底牌', async () => {
  const table = await startTable({ seatCount: 6, botCount: 0, humans: 6 });
  try {
    const ids = table.seats.map(seat => seat.playerId);
    assert.equal(table.lobby.botCount, 0);
    assert.deepEqual(table.lobby.players.map((player: any) => [player.seatIndex, player.isAI]),
      [[0, false], [1, false], [2, false], [3, false], [4, false], [5, false]]);

    const startAt = table.clients[0].messages.length;
    table.clients[0].send({ type: 'start_game' });
    let settled = (await table.clients[0].waitFor(message => message.type === 'game_state', startAt)).state;
    assert.equal(settled.players.filter((player: any) => player.isAI).length, 0);
    assert.equal(totalChips(settled), 6000);
    for (let hand = 0; hand < 2; hand++) {
      settled = await playToShowdown(table.clients, settled.handNumber);
      const views = table.clients.map(client => client.latestState());
      for (const state of views) {
        assert.deepEqual(publicState(state), publicState(views[0]), 'six humans share one public state');
        assert.equal(state.pot, 0);
        assert.equal(chipsInPlay(state), 6000);
        assert.equal(state.showdownSummary.totalPot,
          state.showdownSummary.payouts.reduce((sum: number, payout: any) => sum + payout.amount, 0));
      }
      if (hand === 0) {
        const next = await startNextHand(table.clients, settled);
        assert.equal(totalChips(next), 6000);
        settled = next;
      }
    }
    assertNoCardLeak(table.clients, ids);
    for (const client of table.clients) assert.equal(client.latestState().players.length, 6);
    console.log('PASS six real humans play two straight hands with identical public state and private hole cards');
  } finally { await table.close(); }
});

await test('六座混合桌客人掉线：当手弃牌、其余继续、离线跳过发牌与盲注、凭原凭据回座并从下一手参与', async () => {
  const table = await startTable({
    seatCount: 6,
    botCount: 3,
    humans: 3,
    botProfiles: ['simple', 'jax', 'talibus']
  });
  try {
    const [host, guest, third] = table.clients;
    const ids = table.seats.map(seat => seat.playerId);
    const guestId = ids[1];
    const startAt = host.messages.length;
    host.send({ type: 'start_game' });
    const opening = (await host.waitFor(message => message.type === 'game_state', startAt)).state;

    // 把行动点交给第二位真人再断线：此时他仍有合法动作，掉线必须按当手弃牌处理。
    await actUntil([host, third, guest], opening.handNumber, () => guest.latestState()?.canHumanAct === true);
    const beforeDrop = guest.latestState();
    assert.equal(beforeDrop.currentPlayerId, guestId);
    guest.ws.terminate();

    await until(() => host.latestState()?.players.find((player: any) => player.id === guestId)?.isDisconnected === true,
      'the guest to be marked disconnected');
    const afterDrop = host.latestState();
    const dropped = afterDrop.players.find((player: any) => player.id === guestId);
    assert.equal(dropped.isDeparted, false, 'a drop keeps the seat instead of leaving it');
    assert.equal(dropped.isActive, false, 'an action-capable guest is folded for the current hand');
    assert.equal(dropped.chipsInPot, beforeDrop.players.find((player: any) => player.id === guestId).chipsInPot,
      'folding the dropped seat takes no extra chips');
    assert.notEqual(afterDrop.currentPlayerId, guestId, 'the turn moves past the dropped seat');

    const settled = await playToShowdown([host, third], afterDrop.handNumber);
    for (const client of [host, third]) {
      const state = client.latestState();
      assert.equal(state.pot, 0);
      assert.equal(chipsInPlay(state), 6000);
      assert.equal(state.players.find((player: any) => player.id === guestId).isDisconnected, true);
    }
    const guestChips = settled.players.find((player: any) => player.id === guestId).chips;

    // 其他玩家照常开下一手：离线座位不发牌、不扣盲注、不参与庄家轮转。
    const offline = await startNextHand([host, third], settled);
    const skipped = offline.players.find((player: any) => player.id === guestId);
    assert.equal(skipped.cards.length, 0, 'an offline seat receives no cards');
    assert.equal(skipped.chipsInPot, 0, 'an offline seat pays no blinds');
    assert.equal(skipped.chips, guestChips, 'an offline seat neither wins nor loses during the missed hand');
    assert.equal(skipped.isActive, false);
    assert.notEqual(offline.players.find((player: any) => player.isDealer).id, guestId,
      'button rotation skips the offline seat');
    // 离线座位既没发牌也没投入：本手底池完全来自仍在桌的座位。
    assert.equal(offline.pot, offline.players.reduce((sum: number, player: any) => sum + player.chipsInPot, 0));
    assert.equal(offline.players.filter((player: any) => player.chipsInPot > 0).some((player: any) => player.id === guestId), false);

    // 原房间号 + 原凭据回原座位，当手仍不参与，下一手正常入局。
    const reconnected = await GameClient.connect(table.url);
    reconnected.send({ type: 'resume_session', code: table.seats[1].code, sessionId: table.seats[1].sessionId });
    const resumed = await reconnected.waitFor(message => message.type === 'session_resumed' || message.type === 'session_expired');
    assert.equal(resumed.type, 'session_resumed');
    assert.equal(resumed.playerId, guestId);
    assert.notEqual(resumed.sessionId, table.seats[1].sessionId, 'a successful resume rotates the credential');
    await until(() => reconnected.latestState()?.players.length === 6, 'the resumed client to receive a six-seat snapshot');
    const resumedView = reconnected.latestState();
    const back = resumedView.players.find((player: any) => player.id === guestId);
    assert.equal(back.isDisconnected, false);
    assert.equal(back.cards.length, 0, 'reconnecting does not deal into the interrupted hand');
    assert.equal(resumedView.players.length, 6, 'resume never creates a second seat');

    const currentHand = await playToShowdown([host, third, reconnected], resumedView.handNumber);
    await startNextHand([host, third, reconnected], currentHand);
    const next = reconnected.latestState();
    const joined = next.players.find((player: any) => player.id === guestId);
    assert.equal(joined.isActive, true, 'the resumed seat joins the next hand');
    assert.equal(joined.cards.length, 2, 'the resumed seat receives its own two hole cards');
    assert.equal(joined.isDisconnected, false);
    assert.equal(next.players.find((player: any) => player.id === guestId).seatIndex, 1,
      'the resumed seat keeps its original physical seat');
    assert.equal(totalChips(next), 6000);
    reconnected.ws.close();
    console.log('PASS a six-seat guest drop folds the hand, skips offline deals/blinds, and resumes into the next hand');
  } finally { await table.close(); }
});

await test('六座混合桌已全下的客人掉线仍保留结算资格，下一手同样跳过', async () => {
  const table = await startTable({
    seatCount: 6,
    botCount: 3,
    humans: 3,
    botProfiles: ['simple', 'jax', 'talibus'],
    stacks: [1000, 1000, 10, 1000, 1000, 1000]
  });
  try {
    const [host, second, short] = table.clients;
    const ids = table.seats.map(seat => seat.playerId);
    const shortId = ids[2];
    const startAt = host.messages.length;
    host.send({ type: 'start_game' });
    const opening = (await host.waitFor(message => message.type === 'game_state', startAt)).state;
    const allIn = opening.players.find((player: any) => player.id === shortId);
    assert.equal(allIn.chips, 0, 'the short big blind is all-in from the blind');
    assert.equal(allIn.isActive, true);
    short.ws.terminate();

    await until(() => {
      const player = host.latestState()?.players.find((item: any) => item.id === shortId);
      return player?.isDisconnected === true && player?.isActive === true;
    }, 'the all-in guest to be marked disconnected without losing eligibility');
    const dropped = host.latestState().players.find((player: any) => player.id === shortId);
    assert.equal(dropped.isDeparted, false);
    assert.equal(dropped.chips, 0);

    const settled = await playToShowdown([host, second], host.latestState().handNumber);
    const summary = settled.showdownSummary;
    assert.equal(summary.allInPlayerIds.includes(shortId), true, 'the dropped all-in seat is still settled');
    assert.equal(summary.pots.some((pot: any) => pot.eligiblePlayerIds.includes(shortId)), true,
      'the dropped all-in seat keeps its pot eligibility');
    assert.equal(chipsInPlay(settled), 5010);
    assert.equal(settled.pot, 0);
    assert.equal(summary.totalPot, summary.payouts.reduce((sum: number, payout: any) => sum + payout.amount, 0));

    const next = await startNextHand([host, second], settled);
    const skipped = next.players.find((player: any) => player.id === shortId);
    assert.equal(skipped.cards.length, 0);
    assert.equal(skipped.chipsInPot, 0);
    assert.equal(skipped.isActive, false);
    assert.notEqual(next.players.find((player: any) => player.isDealer).id, shortId,
      'the dropped seat also rotates out of the button while offline');
    assert.equal(totalChips(next), 5010);
    console.log('PASS a dropped all-in six-seat guest keeps settlement eligibility and is skipped next hand');
  } finally { await table.close(); }
});

await test('六座混合桌重复 requestId 只扣款一次', async () => {
  const table = await startTable({
    seatCount: 6,
    botCount: 3,
    humans: 3,
    botProfiles: ['simple', 'jax', 'talibus']
  });
  try {
    const host = table.clients[0];
    const startAt = host.messages.length;
    host.send({ type: 'start_game' });
    await host.waitFor(message => message.type === 'game_state', startAt);
    await until(() => host.latestState()?.canHumanAct === true, 'the host action point');
    const before = host.latestState();
    const action = passiveAction(before);
    const requestId = `six-seat-${before.handNumber}-${before.actionIndex}`;
    host.send({ type: 'player_action', action, requestId });
    await until(() => host.latestState()?.canHumanAct === false &&
      host.latestState()?.actionIndex === before.actionIndex + 1, 'the first request to be applied');
    const applied = host.latestState();
    const chips = applied.players.map((player: any) => player.chips);
    const inPot = applied.players.map((player: any) => player.chipsInPot);

    host.send({ type: 'player_action', action, requestId });
    host.send({ type: 'ping' });
    await host.waitFor(message => message.type === 'pong');
    const replay = host.latestState();
    assert.deepEqual(replay.players.map((player: any) => player.chips), chips, 'a repeated requestId never deducts twice');
    assert.deepEqual(replay.players.map((player: any) => player.chipsInPot), inPot);
    assert.equal(replay.pot, applied.pot);
    assert.equal(replay.actionIndex, applied.actionIndex, 'a repeated requestId never adds a second public action');
    assert.equal(host.messages.filter(message => message.type === 'error').length, 0,
      'the duplicate is swallowed before the turn check');
    console.log('PASS a repeated requestId at a six-seat table is applied exactly once');
  } finally { await table.close(); }
});

Math.random = originalRandom;
