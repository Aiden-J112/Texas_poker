import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import { searchTalibusAction, type TalibusWorld } from '../src/app/ai/talibus/search';
import { runMemoryPairReview } from '../src/app/ai/talibus/memoryPairReview';
import { createSeededRandom } from '../src/app/ai/talibus/seededRandom';
import { TALIBUS_ACTION_COUNT } from '../src/app/ai/talibus/modelContract';
import {
  getTalibusMemoryBadge,
  getTalibusMemoryFacts,
  getTalibusMemoryPairFact
} from '../src/app/components/poker/talibusSearchDisplay';
import { SimpleGameAdapter, type BotDecisionRecord } from '../src/app/adapters/SimpleGameAdapter';
import {
  buildHeadsUpTable,
  card,
  fastConfig,
  fixedInfer,
  seededRandom
} from './helpers/talibusPlusFixtures';
import type { Card } from '../src/app/types/gameTypes';

/**
 * #37 审查要求的确定性端到端验收场景：
 * 真实搜索出牌 → 复用同一回合种子与抽样输入做配对复核 → 复盘显示「配对确认改选」。
 * 这套断言同时锁住审查的四条结论：实际出牌被记忆侧复现、两侧逐轮发牌一致、
 * 基线侧动作确实不同、超时或回退只能停在归因未确认。
 */

const HERO: [Card, Card] = [card('A', 'clubs'), card('K', 'diamonds')];
const VILLAIN: [Card, Card] = [card('Q', 'spades'), card('Q', 'diamonds')];
const BOARD: [Card, Card, Card, Card, Card] = [
  card('9', 'spades'), card('8', 'diamonds'), card('2', 'clubs'),
  card('5', 'hearts'), card('3', 'spades')
];

const SEED = 7;

/** 20 手都跟注的粘性对手：面对下注时记忆会把弃牌概率压下去。 */
function stickyOpponent(): OpponentMemorySnapshot {
  const memory = new OpponentMemory();
  for (let hand = 1; hand <= 20; hand++) {
    memory.record({
      playerId: 1,
      hand,
      street: 'river',
      action: 'call',
      amountToCall: 60,
      potBeforeAction: 100,
      amount: 60,
      validActions: ['fold', 'call', 'raise']
    });
  }
  return memory.getSnapshot();
}

function riverTable() {
  return buildHeadsUpTable({
    street: 'river',
    hero: HERO,
    villain: VILLAIN,
    board: BOARD,
    riverAction: 'bet',
    riverBet: 60
  });
}

const worldSignature = (world: TalibusWorld): string =>
  JSON.stringify({
    hole: [...world.holeCards.entries()].sort((left, right) => left[0] - right[0]),
    deck: world.deck
  });

interface DecisionRun {
  table: ReturnType<typeof riverTable>;
  snapshot: ReturnType<ReturnType<typeof riverTable>['getSnapshot']>;
  validActions: string[];
  memory: OpponentMemorySnapshot;
  search: Awaited<ReturnType<typeof searchTalibusAction>>;
  worlds: string[];
}

/** 走一遍真实决策路径：同一回合种子派生搜索动作流与发牌流。 */
async function decide(): Promise<DecisionRun> {
  const table = riverTable();
  const snapshot = table.getSnapshot();
  const validActions = table.getValidActions(0);
  const memory = stickyOpponent();
  const worlds: string[] = [];
  const search = await searchTalibusAction({
    snapshot,
    playerId: 0,
    validActions,
    original: { action: 'fold', amount: 0 },
    infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
    random: createSeededRandom(SEED),
    worldSeed: SEED,
    config: fastConfig,
    opponentMemory: memory,
    currentHand: 20,
    onWorld: (_round, world) => worlds.push(worldSignature(world))
  });
  return { table, snapshot, validActions, memory, search, worlds };
}

test('端到端验收：实际出牌被记忆侧复现，配对确认改选并显示在复盘里', async () => {
  const decision = await decide();

  // 实际搜索确实参考了记忆，且最终出牌沿用原动作（弃牌）。
  assert.ok(decision.search.memory);
  assert.ok(decision.search.memory!.shifted > 0, '真实搜索应真的调整了模拟概率');
  assert.equal(decision.search.status, 'kept');
  assert.equal(decision.search.action.action, 'fold');

  const baselineWorlds: string[] = [];
  const review = await runMemoryPairReview({
    snapshot: decision.snapshot,
    playerId: 0,
    validActions: decision.validActions,
    original: decision.search.original,
    // 真实牌桌落地的动作与金额，就是搜索给出的这一手。
    final: { action: decision.search.action.action, amount: decision.search.action.amount },
    originalStatus: decision.search.status,
    infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
    config: fastConfig,
    opponentMemory: decision.memory,
    currentHand: 20,
    budgetMs: 20_000,
    seed: SEED
  });

  assert.equal(review.status, 'confirmed');
  assert.equal(review.reason, undefined);
  assert.deepEqual(review.memory, { action: 'fold', amount: 0 });
  assert.ok(review.baseline);
  assert.notEqual(review.baseline!.action, review.memory!.action, '基线侧必须真的选了别的动作');
  assert.equal(review.memoryStatus, 'kept');
  assert.equal(review.baselineStatus, 'changed');
  assert.equal(review.memoryRounds, review.baselineRounds, '两侧应跑完同样多的模拟轮次');

  // 复盘层：确认改选事实 + 徽标。
  const pairFact = getTalibusMemoryPairFact(review);
  assert.ok(pairFact);
  assert.match(pairFact!.value, /^确认改选：记忆侧 弃牌 → 基线侧 /);

  const record: BotDecisionRecord = {
    playerId: 1,
    playerName: 'Bot 1',
    botProfile: 'talibus-plus',
    source: 'talibus',
    stage: 'river',
    actionIndex: 4,
    action: decision.search.action.action,
    amount: decision.search.action.amount,
    search: decision.search,
    memoryPair: review
  };
  assert.deepEqual(getTalibusMemoryBadge(record), { tone: 'memory-confirmed', label: '配对确认改选' });
  assert.ok(getTalibusMemoryFacts(decision.search).length > 0);

  // 基线侧的世界用同一 seed 重跑一遍，逐轮发牌应与实际决策完全一致。
  const replay = await searchTalibusAction({
    snapshot: decision.snapshot,
    playerId: 0,
    validActions: decision.validActions,
    original: decision.search.original,
    infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
    random: createSeededRandom(SEED),
    worldSeed: SEED,
    config: fastConfig,
    onWorld: (_round, world) => baselineWorlds.push(worldSignature(world))
  });
  assert.deepEqual(baselineWorlds, decision.worlds, '同种子下每轮对手底牌与未来发牌应完全一致');
  assert.ok(baselineWorlds.length > 1);
  // 基线侧（无记忆）在同一批发牌上会改选到别的动作——这正是配对确认改选的来源。
  assert.equal(replay.status, review.baselineStatus);
  assert.equal(replay.action.action, review.baseline!.action);
  assert.equal(replay.action.amount, review.baseline!.amount);
});

test('端到端验收：原搜索超时或回退时只能保持归因未确认', async () => {
  const decision = await decide();

  for (const status of ['skipped', 'failed'] as const) {
    const review = await runMemoryPairReview({
      snapshot: decision.snapshot,
      playerId: 0,
      validActions: decision.validActions,
      original: decision.search.original,
      final: { action: decision.search.action.action, amount: decision.search.action.amount },
      originalStatus: status,
      infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
      config: fastConfig,
      opponentMemory: decision.memory,
      currentHand: 20,
      budgetMs: 20_000,
      seed: SEED
    });
    assert.equal(review.status, 'skipped');
    assert.equal(review.reason, 'original-incomplete');

    const record: BotDecisionRecord = {
      playerId: 1,
      playerName: 'Bot 1',
      botProfile: 'talibus-plus',
      source: 'talibus',
      stage: 'river',
      actionIndex: 4,
      action: decision.search.action.action,
      amount: decision.search.action.amount,
      search: decision.search,
      memoryPair: review
    };
    assert.deepEqual(getTalibusMemoryBadge(record), { tone: 'memory-pending', label: '归因未确认' });
    assert.equal(getTalibusMemoryPairFact(review)!.value, '归因未确认（原搜索未完成）');
  }
});

test('端到端验收：引擎回退到别的动作时不能算作记忆改选', async () => {
  const decision = await decide();

  // 模拟落地被拒后回退到另一个动作：记忆侧复现不出来，只能停在归因未确认。
  const review = await runMemoryPairReview({
    snapshot: decision.snapshot,
    playerId: 0,
    validActions: decision.validActions,
    original: decision.search.original,
    final: { action: decision.search.action.action === 'fold' ? 'raise' : 'fold', amount: 0 },
    originalStatus: decision.search.status,
    infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
    config: fastConfig,
    opponentMemory: decision.memory,
    currentHand: 20,
    budgetMs: 20_000,
    seed: SEED
  });

  assert.equal(review.status, 'skipped');
  assert.equal(review.reason, 'memory-diverged');

  const record: BotDecisionRecord = {
    playerId: 1,
    playerName: 'Bot 1',
    botProfile: 'talibus-plus',
    source: 'jax-fallback',
    stage: 'river',
    actionIndex: 4,
    action: 'raise',
    amount: 0,
    search: decision.search,
    memoryPair: review
  };
  assert.deepEqual(getTalibusMemoryBadge(record), { tone: 'memory-pending', label: '归因未确认' });
  assert.equal(getTalibusMemoryPairFact(review)!.value, '归因未确认（记忆侧未复现实际出牌）');
});

const flushAsync = () => new Promise<void>(resolve => setImmediate(resolve));

async function waitFor(probe: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (probe()) return;
    await new Promise<void>(resolve => setTimeout(resolve, 5));
  }
  throw new Error('waitFor timeout');
}

/**
 * 真实牌局的合法动作掩码按街变化，固定槽位的推理分布会因槽位不可用而整体为 0，
 * 进而让引擎回退到 jax-fallback、根本不启动搜索。这里按掩码把概率落到当前可用的
 * 槽位上，保证适配器路径真的走「Talibus+ 搜索 → 真实出牌 → 配对复核」。
 */
function adaptiveInfer(shape: { fold: number; raise: number }) {
  return async (input: { features: Float32Array; actionMask: Float32Array }) => {
    const values = new Float32Array(TALIBUS_ACTION_COUNT);
    const mask = input.actionMask;
    let raiseSlot = -1;
    for (let slot = 3; slot < TALIBUS_ACTION_COUNT; slot++) {
      if (mask[slot] > 0) {
        raiseSlot = slot;
        break;
      }
    }
    const canFold = mask[0] > 0;
    const checkSlot = mask[1] > 0 ? 1 : mask[2] > 0 ? 2 : -1;
    let remaining = 1;
    if (canFold) {
      values[0] = shape.fold;
      remaining -= shape.fold;
    }
    if (raiseSlot >= 0) {
      values[raiseSlot] = shape.raise;
      remaining -= shape.raise;
    }
    if (checkSlot >= 0) values[checkSlot] += Math.max(0, remaining);
    else if (canFold) values[0] += Math.max(0, remaining);
    return values;
  };
}

/**
 * #37 审查要求的适配器级验收：不再直接调用搜索与复核，而是让 `SimpleGameAdapter`
 * 自己完成「传种子 → 搜索 → 经引擎真实出牌 → 复盘写回」。断言同时锁住三件事：
 * 已提交动作与记忆侧结论一致、基线侧动作确实不同、复盘真的记下「确认改选」。
 */
test('适配器端到端验收：真实出牌落地后配对复核确认改选', async () => {
  const original = Math.random;
  Math.random = () => 0.999999;
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: adaptiveInfer({ fold: 0.9, raise: 0.05 }), random: seededRandom(11) },
    talibusSearch: {
      rounds: 8,
      minSamples: 4,
      batchSize: 2,
      advantageThreshold: 1,
      batchWinRatio: 0.6,
      timeLimitMs: 4000
    },
    memoryPairReview: { budgetMs: 3000 }
  });
  try {
    adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['talibus-plus'], memorySeats: [true] });
    const memory = (adapter as unknown as { opponentMemory: OpponentMemory }).opponentMemory;
    for (let hand = 1; hand <= 20; hand++) {
      memory.record({
        playerId: 0,
        hand,
        street: 'flop',
        action: 'call',
        amountToCall: 60,
        potBeforeAction: 100,
        amount: 60,
        validActions: ['fold', 'call', 'raise']
      });
    }

    adapter.startGame();
    for (let step = 0; step < 40; step++) {
      const state = adapter.getCurrentState();
      if (state.stage === 'showdown' || state.stage === 'idle') break;
      if (state.currentPlayerId !== 0) {
        await flushAsync();
        await new Promise<void>(resolve => setTimeout(resolve, 5));
        continue;
      }
      const actions = state.humanValidActions;
      const choice = actions.includes('check') ? 'check' : actions.includes('call') ? 'call' : actions[0];
      if (!adapter.playerAction(choice)) break;
    }

    await waitFor(() => adapter.getCurrentState().botDecisions.some(entry => entry.memoryPair !== undefined));

    const state = adapter.getCurrentState();
    const record = state.botDecisions.find(entry => entry.memoryPair !== undefined);
    assert.ok(record, '适配器没有写回配对复核');
    const review = record.memoryPair!;
    assert.equal(review.status, 'confirmed');
    assert.equal(review.reason, undefined);
    assert.ok(review.sharedSamples && review.sharedSamples > 0, '两侧没有共享的模拟决策，抽样对照不成立');
    assert.ok(review.memory, '复盘缺少记忆侧结论');
    assert.ok(review.baseline, '复盘缺少基线侧结论');

    // 已提交动作与金额必须与记忆侧结论一致。
    assert.equal(review.memory.action, record.action);
    assert.equal(review.memory.amount, record.amount);
    // 基线侧必须真的不同，否则「确认改选」不成立。
    assert.notEqual(
      `${review.baseline.action}:${review.baseline.amount}`,
      `${review.memory.action}:${review.memory.amount}`
    );

    // 真实牌桌记录的动作也要与复盘一致（捕获适配器落地接错）。
    const publicAction = state.handActions[record.actionIndex];
    assert.ok(publicAction, '复盘记录的行动序号没有对应的真实出牌');
    assert.equal(publicAction.playerId, record.playerId);
    assert.equal(publicAction.action, record.action);
    assert.equal(publicAction.amount, record.amount);

    assert.deepEqual(getTalibusMemoryBadge(record), { tone: 'memory-confirmed', label: '配对确认改选' });
    assert.match(getTalibusMemoryPairFact(review)!.value, /^确认改选：记忆侧 .+ → 基线侧 /);

    // 引用数与三类结论必须守恒：取消或换手也不允许让结论凭空消失。
    const stats = state.talibusStats;
    assert.ok(stats);
    assert.equal(
      stats.memoryReferenced,
      stats.memoryPairConfirmed + stats.memoryPairUnconfirmed + stats.memoryPairSkipped
    );
    assert.equal(stats.memoryPairConfirmed, 1);
  } finally {
    adapter.dispose();
    Math.random = original;
  }
});
