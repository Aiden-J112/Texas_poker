import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TalibusDecisionEvent } from '../server/createPokerServer';
import { AIDecisionService } from '../src/app/ai/engine/AIDecisionService';
import type { OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import { GameClient, startWsGame } from './helpers/wsGame';

/**
 * 联机 Talibus+ 的搜索与记忆装配。
 *
 * 关键验收：同桌两个 Talibus+、一开一关。两个座位都真的走搜索（`decideTalibusPlusAction`），
 * 但只有开启记忆的座位才把本桌记忆快照交进搜索；关闭的座位即便记忆里有观察也不传。
 * 这里在服务端决策入口上做观察，避免依赖推理内部细节。
 */

type SearchCall = {
  playerId: number;
  hasMemory: boolean;
  currentHand: number | undefined;
  worldSeed: number | undefined;
  searchRandom: unknown;
  /** 本次搜索里记忆真的改动了模拟行动概率的次数。 */
  memoryShifted: number | undefined;
  memoryReferences: number | undefined;
  /** 交给搜索的记忆快照里，面对压力（下注）观察的总条数。 */
  pressureObservations: number;
  /** 交给搜索的记忆快照里，主动进攻观察的总条数。 */
  aggressionObservations: number;
  /** 交给搜索的记忆快照里出现过的参与者 id（联机 Bot 为负数）。 */
  memoryPlayerIds: number[];
};

const calls: SearchCall[] = [];
const originalPlus = AIDecisionService.prototype.decideTalibusPlusAction;
AIDecisionService.prototype.decideTalibusPlusAction = async function (snapshot, playerId, validActions, options) {
  const memory = (options as { opponentMemory?: OpponentMemorySnapshot }).opponentMemory;
  const pressureObservations = memory?.players.reduce(
    (sum, player) => sum + player.preflop.pressure.observations.length + player.postflop.pressure.observations.length, 0) ?? 0;
  const aggressionObservations = memory?.players.reduce(
    (sum, player) => sum + player.preflop.aggression.observations.length + player.postflop.aggression.observations.length, 0) ?? 0;
  const call: SearchCall = {
    playerId,
    hasMemory: memory !== undefined,
    currentHand: (options as { currentHand?: number }).currentHand,
    worldSeed: (options as { worldSeed?: number }).worldSeed,
    searchRandom: (options as { searchRandom?: unknown }).searchRandom,
    memoryShifted: undefined,
    memoryReferences: undefined,
    pressureObservations,
    aggressionObservations,
    memoryPlayerIds: memory?.players.map(player => player.playerId) ?? []
  };
  calls.push(call);
  const decision = await originalPlus.call(this, snapshot, playerId, validActions, options as never);
  // 搜索元数据是「记忆是否真的调整了模拟行动概率」的公开证据。
  const usage = decision.search?.memory;
  call.memoryShifted = usage?.shifted;
  call.memoryReferences = usage?.references.length;
  return decision;
};

const policyOutput = (slot: number) => {
  const output = new Float32Array(13);
  output[slot] = 1;
  return output;
};

/** 每三次能加注的机会加注一次，制造面对下注的牌局与观察。 */
let raiseCounter = 0;
/** 真人每两次机会下注一次，让模拟里出现压力情境。 */
let humanRaiseCounter = 0;
/** 模拟里零压力时的主动下注轮次计数。 */
let openBetCounter = 0;

const events: TalibusDecisionEvent[] = [];
const server = await startWsGame({
  stageTransitionDelayMs: 5,
  talibus: {
    // 目标是让模拟里稳定出现「对手面对下注」的机会，并且模型分布同时含 fold 与继续两类质量。
    // - 零压力时：既可能主动下注（制造后续压力），也可能过牌；
    // - 面对下注时：同时给出 fold 与 call 概率，记忆才有概率质量可以移动。
    // 若面对下注时直接给出 fold=1，分布里没有 continue 质量，调整函数会原样返回。
    infer: async input => {
      const canCheck = input.actionMask[1] === 1;
      const canCall = input.actionMask[2] === 1;
      const canFold = input.actionMask[0] === 1;
      const raiseSlot = input.actionMask.findIndex((mask, slot) => slot >= 3 && mask === 1);
      const output = new Float32Array(13);

      if (canFold && canCall && !canCheck) {
        // 面对下注：弃牌与跟注各占一部分，让记忆可以在这两类之间移动质量。
        output[0] = 0.5;
        output[2] = 0.5;
        return output;
      }
      if (canCheck) {
        if (raiseSlot > 0 && (++openBetCounter % 2 === 0)) {
          output[raiseSlot] = 0.5;
          output[1] = 0.5;
          return output;
        }
        return policyOutput(1);
      }
      if (canCall) return policyOutput(2);
      if (canFold) return policyOutput(0);
      return policyOutput(1);
    },
    random: () => 0.5
  },
  // 搜索本身要快：这里验证的是记忆装配，不是搜索质量。
  talibusSearch: {
    rounds: 8,
    minSamples: 2,
    batchSize: 2,
    advantageThreshold: 1_000,
    batchWinRatio: 0.625,
    inferenceTimeoutMs: 200,
    timeLimitMs: 6_000
  },
  onTalibusDecision: event => events.push(event)
});

try {
  const host = await GameClient.connect(server.url);
  host.send({
    type: 'create_room',
    seatCount: 3,
    botCount: 2,
    botProfiles: ['talibus-plus', 'talibus-plus'],
    memorySeats: [true, false]
  });
  const joined = await host.waitFor(message => message.type === 'room_joined');
  assert.deepEqual(joined.botProfiles, ['talibus-plus', 'talibus-plus']);
  assert.deepEqual(joined.memorySeats, [true, false]);

  host.send({ type: 'start_game' });
  const opening = await host.waitFor(message => message.type === 'game_state');
  assert.deepEqual(
    opening.state.players.filter((player: any) => player.isAI).map((player: any) => player.memoryEnabled),
    [true, false],
    '两个 Talibus+ 座位各自保留自己的记忆开关'
  );

  const botIds = opening.state.players.filter((player: any) => player.isAI).map((player: any) => player.id);
  assert.equal(botIds.length, 2);

  // 打三手：真人一律 check/call，让两个电脑都真的行动。
  // 逐手循环：先把当前手打到摊牌，再立刻请求下一手，直到累计三手摊牌。
  const hands = new Set<number>();
  for (let step = 0; step < 1_800 && hands.size < 3; step++) {
    const state = host.latestState();
    if (!state) {
      await sleep(5);
      continue;
    }
    if (state.stage === 'showdown') {
      if (hands.has(state.handNumber)) {
        await sleep(5);
        continue;
      }
      hands.add(state.handNumber);
      if (hands.size >= 3) break;
      // 立刻开下一手；等待更小的手牌号会一直等不到。
      const after = host.messages.length;
      host.send({ type: 'start_game', handNumber: state.handNumber });
      await host.waitFor(
        message => message.type === 'game_state' && message.state.handNumber > state.handNumber,
        after
      );
      continue;
    }
    if (state.canHumanAct) {
      // 真人混合下注与过牌：只有出现「面对下注」的机会，对手记忆才会积累压力观察，
      // 搜索的模拟里也才有压力情境可以让记忆移动概率质量。
      const canRaise = state.humanValidActions.includes('raise');
      const action = canRaise && (humanRaiseCounter++ % 2 === 0)
        ? 'raise'
        : state.humanValidActions.includes('check') ? 'check' : 'call';
      host.send({
        type: 'player_action',
        action,
        ...(action === 'raise' ? { amount: 40 } : {})
      });
    }
    await sleep(5);
  }
  assert.equal(hands.size, 3, `三手都打到摊牌，实际 ${hands.size}`);
  assert.ok(calls.length > 0, '联机 Talibus+ 座位确实走了搜索链路');
  assert.ok(events.length > 0, '搜索决策真的落到了牌桌上');
  assert.ok(events.every(event => event.source === 'talibus'), '固定推理下所有决策都由模型给出');

  // 两个座位都搜索，但只有开启记忆的座位才可能带记忆。
  const bySeat = new Map<number, SearchCall[]>();
  for (const call of calls) {
    const list = bySeat.get(call.playerId) ?? [];
    list.push(call);
    bySeat.set(call.playerId, list);
  }
  assert.deepEqual([...bySeat.keys()].sort(), [...botIds].sort(), '两个 Talibus+ 座位都搜索过');

  const memorySeat = bySeat.get(botIds[0]) ?? [];
  const plainSeat = bySeat.get(botIds[1]) ?? [];
  assert.ok(memorySeat.length > 0 && plainSeat.length > 0);
  // 关闭记忆的座位永远不传记忆快照。
  assert.equal(plainSeat.every(call => !call.hasMemory), true, '关闭记忆的 Talibus+ 座位不传记忆');
  // 每个 Talibus+ 决策点都从注入流抽了种子，搜索抽样由它派生。
  assert.equal([...memorySeat, ...plainSeat].every(call => typeof call.worldSeed === 'number'), true);
  assert.equal([...memorySeat, ...plainSeat].every(call => typeof call.searchRandom === 'function'), true);

  // 首手里没有观察，开启记忆的座位也拿不到可用证据；后续手才应该出现记忆。
  const memoryHands = memorySeat.filter(call => call.hasMemory);
  assert.ok(
    memorySeat.some(call => call.hasMemory),
    '多手之后，开启记忆的 Talibus+ 座位应当把本桌记忆交给搜索'
  );
  assert.equal(memoryHands.every(call => typeof call.currentHand === 'number'), true);

  // 关键：联机的电脑玩家以负数 id 参与，记忆键必须与牌桌 id 一致，
  // 否则开启记忆的座位只能学到真人、学不到另一个 Bot。
  const trackedIds = new Set<number>();
  for (const call of memorySeat) {
    for (const id of call.memoryPlayerIds) trackedIds.add(id);
  }
  const otherBotId = botIds[1];
  assert.ok(
    trackedIds.has(otherBotId),
    `开启记忆的座位应当学到另一个电脑玩家（id ${otherBotId}）的公开行动，实际记录到的 id：${[...trackedIds].join(',')}`
  );
  assert.ok(
    trackedIds.has(0) || trackedIds.size > 1,
    '记忆里应当不止行动者自身一条记录'
  );

  // 关闭记忆的座位即便本桌已有观察，也从不让记忆影响模拟。
  assert.equal(
    plainSeat.every(call => call.memoryShifted === undefined || call.memoryShifted === 0),
    true,
    '关闭记忆的座位没有记忆调整'
  );

  // 关键证据：开启记忆的座位在本桌已有观察后，记忆必须真的改动过模拟行动概率。
  // 「有观察」只是前提；`shifted > 0` 才证明调整真的作用于模拟分布。
  const withPressure = memoryHands.filter(call => call.pressureObservations > 0);
  const withAggression = memoryHands.filter(call => call.aggressionObservations > 0);
  assert.ok(withAggression.length > 0, '开启记忆的座位交给搜索的快照里应已有主动进攻观察');
  assert.ok(withPressure.length > 0, '开启记忆的座位交给搜索的快照里应已有面对压力的观察');

  const shiftedCalls = memorySeat.filter(call => (call.memoryShifted ?? 0) > 0);
  assert.ok(
    shiftedCalls.length > 0,
    `开启记忆的 Talibus+ 座位应至少有一次记忆真的调整了模拟行动概率（收到快照 ${memoryHands.length} 次，`
    + `其中含压力观察 ${withPressure.length} 次、进攻观察 ${withAggression.length} 次）`
  );
  for (const call of shiftedCalls) {
    assert.ok((call.memoryReferences ?? 0) > 0, '发生模拟调整时应同时给出被参考的对手倾向');
  }
  // 关闭记忆的座位从头到尾都不能出现调整。
  assert.equal(
    plainSeat.every(call => (call.memoryShifted ?? 0) === 0),
    true,
    '关闭记忆的座位从未出现模拟调整'
  );

  console.log(
    `PASS 联机 Talibus+ 记忆：两座位均搜索，仅开启座位传记忆（${memoryHands.length}/${memorySeat.length}），`
    + `快照含压力观察 ${withPressure.length} 次、进攻观察 ${withAggression.length} 次，`
    + `模拟调整 ${shiftedCalls.length} 次，共 ${events.length} 次决策`
  );
} finally {
  AIDecisionService.prototype.decideTalibusPlusAction = originalPlus;
  await server.close();
}
