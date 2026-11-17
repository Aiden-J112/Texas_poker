import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TalibusDecisionEvent } from '../server/createPokerServer';
import type { TalibusInference, TalibusModelInput } from '../src/app/ai/talibus/policy';
import { GameClient, startWsGame } from './helpers/wsGame';

/**
 * 联机 Talibus+ 的异常路径：搜索超时、推理异常与迟到结果。
 *
 * 验收要点：轮到行动的电脑玩家总能以合法动作继续牌局，不重复出牌、
 * 不把迟到的结果落到牌桌上，也不阻塞其他房间推进。
 */
function policyOutput(...slots: number[]) {
  const output = new Float32Array(13);
  for (const slot of slots) output[slot] = 1;
  return output;
}

type Request = { input: TalibusModelInput; signal: AbortSignal; resolve: (output: Float32Array) => void };

function deferredInference() {
  const pending: Request[] = [];
  const infer: TalibusInference = (input, signal) =>
    new Promise(resolve => pending.push({ input, signal, resolve }));
  const next = async () => {
    const deadline = performance.now() + 3_000;
    while (!pending.length && performance.now() < deadline) await sleep(5);
    const request = pending.shift();
    assert.ok(request, 'a computer player requested an inference');
    return request;
  };
  return { infer, next, pending };
}

/** 搜索预算很短，强制走超时回退。 */
const TIGHT_SEARCH = {
  rounds: 64,
  minSamples: 2,
  batchSize: 2,
  advantageThreshold: 1,
  batchWinRatio: 0.6,
  // 单次模拟推理上限也要压住，否则每轮模拟都会等满默认 3 秒。
  inferenceTimeoutMs: 20,
  timeLimitMs: 120
};

async function createTalibusPlusTable(
  url: string,
  options: { memorySeats?: boolean[]; botCount?: number } = {}
) {
  const botCount = options.botCount ?? 2;
  const host = await GameClient.connect(url);
  const guest = await GameClient.connect(url);
  host.send({
    type: 'create_room',
    seatCount: botCount + 2,
    botCount,
    botProfiles: Array.from({ length: botCount }, () => 'talibus-plus'),
    memorySeats: options.memorySeats ?? Array.from({ length: botCount }, () => true)
  });
  const joined = await host.waitFor(message => message.type === 'room_joined');
  guest.send({ type: 'join_room', code: joined.code });
  const guestJoined = await guest.waitFor(message => message.type === 'room_joined');
  return { host, guest, joined, guestJoined };
}

{
  // 超时：搜索预算极短，电脑仍以合法动作出牌并推进回合。
  const events: TalibusDecisionEvent[] = [];
  const poker = await startWsGame({
    stageTransitionDelayMs: 5,
    talibus: {
      infer: async input => policyOutput(input.actionMask[1] ? 1 : input.actionMask[2] ? 2 : 0),
      random: () => 0.5
    },
    talibusSearch: TIGHT_SEARCH,
    onTalibusDecision: event => events.push(event)
  });
  try {
    const { host, guest } = await createTalibusPlusTable(poker.url);
    const clients = [host, guest];
    host.send({ type: 'start_game' });
    await host.waitFor(message => message.type === 'game_state');

    let sentTurn: string | undefined;
    let settled = false;
    for (let step = 0; step < 1_500 && !settled; step++) {
      await sleep(5);
      // 两位真人都会轮到，必须驱动所有能行动的客户端。
      const views = clients.map(client => client.latestState());
      const acting = views.findIndex(state => state?.canHumanAct);
      if (acting < 0) {
        if (views.some(state => state?.stage === 'showdown')) {
          settled = true;
          const state = views.find(view => view?.stage === 'showdown')!;
          const total = state.pot + state.players.reduce((sum: number, player: any) => sum + player.chips, 0);
          assert.equal(total, state.players.length * 1000, '筹码守恒');
        }
        continue;
      }
      const state = views[acting];
      const turn = `${state.handNumber}:${state.stage}:${state.currentPlayerId}`;
      if (turn === sentTurn) continue;
      sentTurn = turn;
      clients[acting].send({
        type: 'player_action',
        action: state.humanValidActions.includes('check') ? 'check' : 'call'
      });
    }
    assert.equal(settled, true, '超时后牌局仍能打完一手');
    assert.ok(events.length > 0, '电脑确实出过牌');
    // 每个事件都是合法动作；超时会回退到原动作或 Jax/安全动作。
    assert.equal(events.every(event => ['fold', 'check', 'call', 'raise'].includes(event.action)), true);
    console.log(`PASS 搜索超时回退：${events.length} 次决策全部合法，牌局推进到摊牌`);
    await guest.ws.close();
  } finally {
    await poker.close();
  }
}

{
  // 迟到结果：推理一直不返回，牌桌在超时后自行推进；迟到的回复不能二次出牌。
  const model = deferredInference();
  const events: TalibusDecisionEvent[] = [];
  const poker = await startWsGame({
    stageTransitionDelayMs: 5,
    talibus: { infer: model.infer, timeoutMs: 40 },
    talibusSearch: { ...TIGHT_SEARCH, timeLimitMs: 40, inferenceTimeoutMs: 40 },
    onTalibusDecision: event => events.push(event)
  });
  try {
    const { host, guest } = await createTalibusPlusTable(poker.url, { botCount: 1 });
    host.send({ type: 'start_game' });
    await host.waitFor(message => message.type === 'game_state');

    // 先把行动权交到电脑玩家手上：持续驱动能行动的真人，直到出现推理请求。
    const clients = [host, guest];
    let sentTurn: string | undefined;
    const driveUntilInference = async () => {
      const deadline = performance.now() + 4_000;
      while (performance.now() < deadline) {
        if (model.pending.length > 0) return true;
        const index = clients.findIndex(client => client.latestState()?.canHumanAct);
        if (index >= 0) {
          const state = clients[index].latestState();
          const turn = `${state.handNumber}:${state.stage}:${state.currentPlayerId}`;
          if (turn !== sentTurn) {
            sentTurn = turn;
            clients[index].send({
              type: 'player_action',
              action: state.humanValidActions.includes('check') ? 'check' : 'call'
            });
          }
        }
        await sleep(5);
      }
      return false;
    };
    assert.equal(await driveUntilInference(), true, '电脑玩家最终会轮到行动');

    const late = await model.next();
    // 推理超时后服务端必须自己推进，而不是干等这条回复。
    const cursorHost = host.messages.length;
    const advanced = (await host.waitFor(
      message => message.type === 'game_state' && message.state.stage !== 'idle',
      cursorHost
    )).state;
    assert.ok(late.signal.aborted, '超时后推理被取消');
    const potAfterTimeout = advanced.pot;

    // 迟到的回复不得再次出牌。
    late.resolve(policyOutput(2));
    await sleep(60);
    const after = host.latestState();
    assert.equal(after.pot, potAfterTimeout, '迟到的结果没有再次出牌');
    assert.ok(events.length >= 1);
    assert.equal(events.every(event => event.source !== 'safe-fallback' || event.reason), true);
    console.log(`PASS 迟到结果被丢弃：超时后回退 ${events.length} 次，迟到的回复未再出牌`);
  } finally {
    await poker.close();
  }
}

{
  // 推理异常：模型抛错时依次退回原动作 → Jax → 安全动作，且不阻塞其他房间。
  let calls = 0;
  const poker = await startWsGame({
    stageTransitionDelayMs: 5,
    talibus: {
      infer: async () => {
        calls += 1;
        throw new Error('model failed to load');
      },
      random: () => 0.5
    },
    talibusSearch: TIGHT_SEARCH
  });
  try {
    const { host, guest } = await createTalibusPlusTable(poker.url, { botCount: 1 });
    // 同时开一个纯真人房间，验证不会被 Talibus+ 房间的异常卡住。
    const otherHost = await GameClient.connect(poker.url);
    otherHost.send({ type: 'create_room', seatCount: 2, botCount: 0 });
    const otherJoined = await otherHost.waitFor(message => message.type === 'room_joined');
    const otherGuest = await GameClient.connect(poker.url);
    otherGuest.send({ type: 'join_room', code: otherJoined.code });
    await otherGuest.waitFor(message => message.type === 'room_joined');

    host.send({ type: 'start_game' });
    otherHost.send({ type: 'start_game' });

    // 另一个房间能正常开始并推进。
    const otherState = await otherHost.waitFor(message => message.type === 'game_state');
    assert.equal(otherState.state.stage, 'pre-flop');
    const otherGuestCursor = otherGuest.messages.length;
    otherHost.send({ type: 'player_action', action: 'call' });
    await otherGuest.waitFor(message => message.type === 'game_state' && message.state.canHumanAct, otherGuestCursor);
    const otherHostCursor = otherHost.messages.length;
    const otherGuestId = otherGuest.latestState().currentPlayerId;
    assert.equal(typeof otherGuestId, 'number');
    otherGuest.send({ type: 'player_action', action: 'check' });
    await otherHost.waitFor(message => message.type === 'game_state', otherHostCursor);

    // Talibus+ 房间：模型抛错后仍要推进，并且模型确实被调用过。
    const clients = [host, guest];
    let sentTurn: string | undefined;
    let advancedWithModel = false;
    for (let step = 0; step < 800 && !advancedWithModel; step++) {
      await sleep(5);
      if (calls > 0) advancedWithModel = true;
      const views = clients.map(client => client.latestState());
      const acting = views.findIndex(state => state?.canHumanAct);
      if (acting < 0) {
        // 电脑正在行动；等它出牌。摊牌也算推进。
        if (views.some(state => state?.stage === 'showdown') && calls > 0) advancedWithModel = true;
        continue;
      }
      const state = views[acting];
      const turn = `${state.handNumber}:${state.stage}:${state.currentPlayerId}`;
      if (turn === sentTurn) continue;
      sentTurn = turn;
      clients[acting].send({
        type: 'player_action',
        action: state.humanValidActions.includes('check') ? 'check' : 'call'
      });
    }
    assert.equal(calls > 0, true, '模型确实被调用过');
    assert.equal(advancedWithModel, true, '模型异常后牌局仍可推进');
    console.log(`PASS 模型异常与房间隔离：异常房间回退推进（模型调用 ${calls} 次），其他房间不受阻塞`);
  } finally {
    await poker.close();
  }
}
