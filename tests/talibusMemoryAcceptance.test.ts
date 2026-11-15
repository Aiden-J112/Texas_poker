import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import { searchTalibusAction, type TalibusWorld } from '../src/app/ai/talibus/search';
import { runMemoryPairReview } from '../src/app/ai/talibus/memoryPairReview';
import { createSeededRandom } from '../src/app/ai/talibus/seededRandom';
import {
  getTalibusMemoryBadge,
  getTalibusMemoryFacts,
  getTalibusMemoryPairFact
} from '../src/app/components/poker/talibusSearchDisplay';
import type { BotDecisionRecord } from '../src/app/adapters/SimpleGameAdapter';
import {
  buildHeadsUpTable,
  card,
  fastConfig,
  fixedInfer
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
